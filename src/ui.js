import * as THREE from 'three';

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

export function setupUI({ scene, camera, renderer, controls, layout, forklift, line, cfg }) {
  let dispatcher = null;
  let hovered = null;
  let selected = null;
  let moveSource = null;
  let follow = false;
  let chase = null; // third-person view: the camera behind this (the forklift or a person)
  let simTime = 0;
  let uiTimer = 0;
  const lastFollowPos = new THREE.Vector3();
  let fly = null;
  let overview = null;
  let lastTasksHtml = '';

  const ui = { simSpeed: 1 };
  let workers = []; // people on foot in the rack warehouse (see attachWorkers)

  // ---------------------------------------------------------------- logging
  ui.log = (msg) => {
    const m = Math.floor(simTime / 60), s = Math.floor(simTime % 60);
    const li = document.createElement('li');
    li.innerHTML = `<b>${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}</b>${esc(msg)}`;
    const log = $('log');
    log.prepend(li);
    while (log.children.length > 120) log.lastChild.remove();
  };

  // ---------------------------------------------------------------- search
  $('locations').innerHTML = layout.slots.map((s) => `<option value="${s.label}">`).join('');
  $('search').addEventListener('submit', (e) => {
    e.preventDefault();
    const q = $('search-input').value.trim().toUpperCase();
    const slot = layout.slotByLabel.get(q);
    if (!slot) {
      ui.log(`Location "${q}" not found`);
      return;
    }
    select(slot);
    focusSlot(slot);
    $('search-input').blur();
  });

  // ---------------------------------------------------------------- picking
  const raycaster = new THREE.Raycaster();
  const ndc = new THREE.Vector2();
  const tooltip = $('tooltip');
  let downAt = null;

  // the pallet jack form only takes floor locations (level 1): while choosing one, only those
  // can be pointed at, and the levels above do not get in the way
  // (the source: one with a pallet on it, the destination: a free one)
  const floorSlots = layout.rackSlots.filter((s) => s.level === 1);
  const jfCandidates = (mode) => floorSlots.filter((s) => !jf.worker || (mode === 'from' ? !jf.worker.fromError(s) : !jf.worker.toError(s, jf.from)));
  function pick(e) {
    ndc.set((e.clientX / innerWidth) * 2 - 1, -(e.clientY / innerHeight) * 2 + 1);
    raycaster.setFromCamera(ndc, camera);
    const hit = raycaster.intersectObjects(jf.mode ? jfCandidates(jf.mode).map((s) => s.hit) : layout.hitMeshes, false)[0];
    return hit ? hit.object.userData.slot : null;
  }

  const el = renderer.domElement;
  el.addEventListener('pointermove', (e) => {
    hovered = pick(e);
    const w = jf.mode ? null : pickActor(e, hovered);
    if (w) {
      hovered = null;
      tooltip.hidden = false;
      tooltip.style.left = `${e.clientX + 14}px`;
      tooltip.style.top = `${e.clientY + 14}px`;
      tooltip.innerHTML = `<b>${esc(actorName(w))}</b> &nbsp;click for actions`;
      el.style.cursor = 'pointer';
      return;
    }
    if (hovered) {
      tooltip.hidden = false;
      tooltip.style.left = `${e.clientX + 14}px`;
      tooltip.style.top = `${e.clientY + 14}px`;
      tooltip.innerHTML = `<b>${hovered.label}</b> &nbsp;${statusBadge(hovered)}`;
    } else tooltip.hidden = true;
    el.style.cursor = hovered ? 'pointer' : '';
  });
  el.addEventListener('pointerleave', () => {
    hovered = null;
    tooltip.hidden = true;
  });
  el.addEventListener('pointerdown', (e) => (downAt = [e.clientX, e.clientY]));
  el.addEventListener('pointerup', (e) => {
    if (!downAt || Math.hypot(e.clientX - downAt[0], e.clientY - downAt[1]) > 5) return;
    const slot = pick(e);
    if (jf.mode) {
      // choosing a location for the pallet jack form
      if (slot) jfChoose(slot);
      return;
    }
    const w = pickActor(e, slot);
    if (w) {
      openMenu(w, e);
      return;
    }
    closeMenu();
    if (moveSource) {
      if (slot) {
        const err = dispatcher.add({ type: 'move', from: moveSource, to: slot });
        if (err) ui.log(err);
      }
      setMoveSource(null);
      if (slot) select(slot);
      return;
    }
    select(slot);
  });
  addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      if (jf.mode) return jfMode(null);
      if (!menu.hidden) return closeMenu();
      if (chase) return setChase(null);
      setMoveSource(null);
      select(null);
    }
  });

  /** Clickable: the forklift, the people on foot in the rack warehouse, the production operators. */
  const actors = () => [forklift, ...workers, ...(line?.operators ?? [])];
  const actorRoots = (w) => (w === forklift ? [forklift.root] : [w.root, w.veh].filter(Boolean));
  const isJack = (w) => typeof w?.fromError === 'function' && Array.isArray(w.orders);
  const actorName = (w) => (w === forklift ? 'Forklift FL-01' : w.name);
  /** The forklift or a person under the pointer (nearer than the location hit, if any). */
  function pickActor(e, slot = null) {
    ndc.set((e.clientX / innerWidth) * 2 - 1, -(e.clientY / innerHeight) * 2 + 1);
    raycaster.setFromCamera(ndc, camera);
    const list = actors();
    const roots = list.flatMap(actorRoots);
    const hits = raycaster.intersectObjects(roots, true);
    if (!hits.length) return null;
    if (slot) {
      const sh = raycaster.intersectObject(slot.hit, false)[0];
      if (sh && sh.distance < hits[0].distance) return null;
    }
    let o = hits[0].object;
    while (o && !roots.includes(o)) o = o.parent;
    return list.find((w) => actorRoots(w).includes(o)) ?? null;
  }

  // ---------------------------------------------------------------- actions for the forklift / a person
  // Click one: a small menu with "Third-person view" (the camera follows behind it), and for the
  // pallet jack operator also "Pallet jack order".
  const menu = document.createElement('div');
  menu.id = 'actor-menu';
  menu.hidden = true;
  document.body.appendChild(menu);
  let menuFor = null;
  function openMenu(w, e) {
    menuFor = w;
    menu.innerHTML = `<div class="am-title">${esc(actorName(w))}</div>
      <div class="am-state muted">${esc(typeof w.state === 'string' ? w.state : '')}</div>
      <button data-a="tpv">${chase === w ? 'Leave third-person view' : 'Third-person view'}</button>
      ${isJack(w) ? '<button data-a="order">Pallet jack order</button>' : ''}`;
    menu.hidden = false;
    const r = menu.getBoundingClientRect();
    menu.style.left = `${Math.min(e.clientX + 12, innerWidth - r.width - 8)}px`;
    menu.style.top = `${Math.min(e.clientY + 12, innerHeight - r.height - 8)}px`;
  }
  function closeMenu() {
    menu.hidden = true;
    menuFor = null;
  }
  menu.addEventListener('click', (e) => {
    const a = e.target.closest('button')?.dataset.a;
    const w = menuFor;
    if (!a || !w) return;
    closeMenu();
    if (a === 'tpv') setChase(chase === w ? null : w);
    if (a === 'order') jfOpen(w);
  });
  // the bar at the top while in third-person view
  const tpvBar = document.createElement('div');
  tpvBar.id = 'tpv-bar';
  tpvBar.hidden = true;
  document.body.appendChild(tpvBar);
  tpvBar.addEventListener('click', (e) => e.target.closest('button') && setChase(null));

  // ---------------------------------------------------------------- pallet jack order form
  // Click the pallet jack operator: a form with the location to take the pallet from (source)
  // and the one to put it on (destination); "Choose location" next to each, then click the
  // location in the rack warehouse.
  const jf = { worker: null, mode: null, from: null, to: null };
  const form = document.createElement('div');
  form.id = 'jack-form';
  form.hidden = true;
  form.innerHTML = `
    <h2>Pallet jack order <button class="link" data-f="close">close ×</button></h2>
    <div class="jf-state muted"></div>
    <label>Source: floor location to take the pallet from</label>
    <div class="jf-row"><input data-i="from" list="jf-taken" placeholder="e.g. C-04-1" autocomplete="off" /><button data-f="from">Choose location</button></div>
    <label>Destination: free floor location to put the pallet on</label>
    <div class="jf-row"><input data-i="to" list="jf-free" placeholder="e.g. D-07-1" autocomplete="off" /><button data-f="to">Choose location</button></div>
    <datalist id="jf-taken"></datalist><datalist id="jf-free"></datalist>
    <div class="jf-msg"></div>
    <div class="row"><button class="primary" data-f="send">Send order</button><button data-f="clear">Clear</button></div>
    <div class="jf-orders"></div>`;
  document.body.appendChild(form);
  const fq = (sel) => form.querySelector(sel);
  const jfMsg = (t, ok = false) => {
    fq('.jf-msg').textContent = t || '';
    fq('.jf-msg').className = `jf-msg ${ok ? 'ok' : ''}`;
  };
  function jfOpen(w) {
    jf.worker = w;
    form.hidden = false;
    jfMsg('Choose the source and the destination: floor locations only (level 1).', true);
    jfRender();
  }
  function jfMode(mode) {
    jf.mode = mode;
    jfLists();
    form.querySelectorAll('[data-f="from"],[data-f="to"]').forEach((b) => b.classList.toggle('on', b.dataset.f === mode));
    $('hint').hidden = !mode;
    if (mode) $('hint').textContent = `Click the ${mode === 'from' ? 'source' : 'destination'} floor location (level 1) in the rack warehouse (Esc to cancel)`;
  }
  function jfSet(which, slot) {
    jf[which] = slot;
    fq(`[data-i="${which}"]`).value = slot?.label ?? '';
  }
  const floorError = (s) => (s && !(s.kind === 'rack' && s.level === 1) ? `${s.label} is not a floor location: choose one on level 1` : null);
  function jfChoose(slot) {
    const w = jf.worker;
    const err = floorError(slot) ?? (jf.mode === 'from' ? w.fromError(slot) : w.toError(slot, jf.from));
    if (jf.mode === 'from' && jf.to && w.toError(jf.to, slot)) jfSet('to', null);
    if (err) return jfMsg(err);
    jfSet(jf.mode, slot);
    jfMsg(`${jf.mode === 'from' ? 'Source' : 'Destination'}: ${slot.label}`, true);
    jfMode(null);
  }
  function jfRender() {
    const w = jf.worker;
    if (!w || form.hidden) return;
    fq('.jf-state').textContent = `${w.name}: ${w.state}`;
    const html = w.orders.length
      ? `<h2>Waiting orders</h2>${w.orders.map((o) => `<div class="muted">${esc(o.from.label)} → ${esc(o.to.label)}</div>`).join('')}`
      : '';
    if (fq('.jf-orders').innerHTML !== html) fq('.jf-orders').innerHTML = html;
    jfLists();
  }
  /** Suggestions: taken floor locations for the source, free ones for the destination. */
  function jfLists() {
    for (const [id, mode] of [['jf-taken', 'from'], ['jf-free', 'to']]) {
      const html = jfCandidates(mode).map((s) => `<option value="${s.label}">`).join('');
      const dl = fq(`#${id}`);
      if (dl.dataset.h !== html) (dl.innerHTML = html), (dl.dataset.h = html);
    }
  }
  form.addEventListener('input', (e) => {
    const which = e.target.dataset?.i;
    if (which) jf[which] = layout.slotByLabel.get(e.target.value.trim().toUpperCase()) ?? null;
  });
  form.addEventListener('click', (e) => {
    const f = e.target.dataset?.f;
    if (!f) return;
    if (f === 'close') {
      jfMode(null);
      form.hidden = true;
    } else if (f === 'from' || f === 'to') {
      jfMode(jf.mode === f ? null : f);
    } else if (f === 'clear') {
      jfSet('from', null);
      jfSet('to', null);
      jfMode(null);
      jfMsg('');
    } else if (f === 'send') {
      const err = floorError(jf.from) ?? floorError(jf.to) ?? jf.worker.order(jf.from, jf.to);
      if (err) return jfMsg(err);
      jfMsg(`Order sent: ${jf.from.label} → ${jf.to.label}`, true);
      jfSet('from', null);
      jfSet('to', null);
      jfRender();
    }
  });

  function select(slot) {
    selected = slot;
    renderSelection(true);
  }

  function setMoveSource(slot) {
    moveSource = slot;
    $('hint').hidden = !slot;
    if (slot) $('hint').textContent = `Moving ${slot.label}: click an empty location (Esc to cancel)`;
  }

  // ---------------------------------------------------------------- selection panel
  function statusBadge(s) {
    if (s.reserved) return '<span class="badge res">RESERVED</span>';
    if (s.kind === 'prod') {
      if (!s.rack) return '<span class="badge empty">FREE</span>';
      return s.rack.load
        ? `<span class="badge full">RACK ${s.rack.id} · ${s.rack.load}/6 cartons</span>`
        : `<span class="badge empty">EMPTY RACK ${s.rack.id}</span>`;
    }
    if (s.kind === 'empties') return `<span class="badge empty">${s.stack.length}/${s.capacity} empty pallets</span>`;
    if (s.kind === 'estore') return s.stack.length ? `<span class="badge full">STACK · ${s.stack.length} empty pallets</span>` : '<span class="badge empty">FREE</span>';
    if (s.pallet && s.sku === 'EMPTY') return '<span class="badge empty">EMPTY PALLET</span>';
    if (s.pallet && s.kind === 'station') return `<span class="badge full">${esc(s.sku)} · ${s.boxesLeft} cartons</span>`;
    if (s.pallet && s.kind === 'palletizer') {
      const dest = s.group ? `back to ${esc(s.group)}` : 'to storage';
      if (s.done) return `<span class="badge full">${esc(s.sku)} · DONE, ${dest}</span>`;
      if (s.group !== null) return `<span class="badge res">STACKING for ${esc(s.group || 'first pallet')} · ${s.placed} cartons</span>`;
      return '<span class="badge empty">EMPTY PALLET</span>';
    }
    if (s.kind === 'rack' && !s.pallet && s.awaitReturn) return `<span class="badge res">AWAITING RETURN · ${esc(s.awaitReturn)}</span>`;
    if (s.pallet) return `<span class="badge full">${esc(s.sku)}</span>`;
    return '<span class="badge empty">EMPTY</span>';
  }

  let lastSelHtml = '';
  function renderSelection(force) {
    const s = selected;
    let html;
    if (!s) {
      html = `<h2>Location</h2><p class="muted">Click a shelf or pallet position in the 3D view.</p>`;
    } else {
      const desc =
        s.kind === 'rack'
          ? `<span>Aisle</span><span>${s.aisle}</span>
             <span>Bay</span><span>${String(s.bay).padStart(2, '0')} (${s.side === 'L' ? 'left / odd' : 'right / even'} side)</span>
             <span>Level</span><span>${s.level} — ${s.height.toFixed(2)} m</span>`
          : s.kind === 'prod'
            ? `<span>Area</span><span>Production warehouse, incoming rack location (served by the AMR)</span>`
          : s.kind === 'station'
            ? `<span>Area</span><span>Robot pallet position (robot ${s.robot})</span>`
          : s.kind === 'palletizer'
            ? `<span>Area</span><span>Palletizing position (robot ${s.robot} stacks the commissioned cartons of one pallet, which then goes back to its rack location)</span>`
          : s.kind === 'estore'
            ? `<span>Area</span><span>Empty pallet storage (behind door 1): the forklift brings the full EMPTY-PAL stack here</span>`
            : `<span>Area</span><span>Empty pallet area (stack)</span>`;
      const busy = s.reserved;
      const btns = [];
      if (s.pallet && !busy) {
        if (s.kind === 'rack' && s.sku !== 'EMPTY' && dispatcher?.stationTarget()) {
          btns.push('<button class="primary" data-act="feed">→ Robot (PAL-01)</button>');
        }
        if (s.kind === 'station' && !s.boxesLeft) btns.push('<button class="primary" data-act="empties">Empty → EMPTY-PAL</button>');
        if (s.sku !== 'EMPTY' && (s.kind !== 'station' || !s.boxesLeft) && (s.kind !== 'palletizer' || line?.pal?.isDone(s))) {
          btns.push('<button data-act="moveto">Move to…</button>');
        }
      }
      if (s.kind !== 'prod') btns.push('<button data-act="goto">Drive here</button>');
      btns.push('<button data-act="focus">Zoom</button>');
      html = `<h2>Location</h2>
        <div class="sel-label">${s.label}</div>
        <div class="kv">${desc}<span>Status</span><span>${statusBadge(s)}</span></div>
        <div class="row">${btns.join('')}</div>`;
    }
    if (force || html !== lastSelHtml) {
      $('selection').innerHTML = html;
      lastSelHtml = html;
    }
  }

  // the side panel's sections are accordions: a click on a section's header folds it away or opens
  // it again (buttons in a header keep working); which are folded is remembered between visits
  const FOLD_KEY = 'hud-folded';
  const folded = new Set(JSON.parse(localStorage.getItem(FOLD_KEY) ?? '[]'));
  const sectionKey = (sec) => sec.id || sec.querySelector('h2')?.firstChild?.textContent?.trim() || '';
  for (const sec of document.querySelectorAll('#hud > section')) sec.classList.toggle('folded', folded.has(sectionKey(sec)));
  $('hud').addEventListener('click', (e) => {
    const h = e.target.closest('h2');
    if (!h || e.target.closest('button') || h.parentElement?.parentElement !== $('hud')) return;
    const sec = h.parentElement;
    const key = sectionKey(sec);
    if (sec.classList.toggle('folded')) folded.add(key);
    else folded.delete(key);
    localStorage.setItem(FOLD_KEY, JSON.stringify([...folded]));
  });

  $('selection').addEventListener('click', (e) => {
    const act = e.target.dataset?.act;
    if (!act || !selected) return;
    const s = selected;
    let err = null;
    if (act === 'putaway') {
      const to = dispatcher.putawayTarget();
      err = to ? dispatcher.add({ type: 'move', from: s, to }) : 'No free rack location';
    } else if (act === 'empties') {
      const to = dispatcher.emptiesTarget();
      err = to ? dispatcher.add({ type: 'move', from: s, to }) : 'Empty pallet area is full or busy';
    } else if (act === 'feed') {
      const to = dispatcher.stationTarget();
      err = to ? dispatcher.add({ type: 'move', from: s, to }) : 'Robot pallet position is not free';
    } else if (act === 'moveto') {
      setMoveSource(s);
    } else if (act === 'goto') {
      err = dispatcher.add({ type: 'goto', to: s });
    } else if (act === 'focus') {
      focusSlot(s);
    }
    if (err) ui.log(err);
    renderSelection(true);
  });

  // ---------------------------------------------------------------- controls panel
  const toggle = (id, on) => $(id).classList.toggle('on', on);
  $('btn-auto').onclick = () => {
    dispatcher.auto = !dispatcher.auto;
    toggle('btn-auto', dispatcher.auto);
    ui.log(`Auto mode ${dispatcher.auto ? 'ON' : 'OFF'}`);
  };
  $('btn-home').onclick = () => dispatcher.add({ type: 'home' });
  $('btn-follow').onclick = () => {
    follow = !follow;
    toggle('btn-follow', follow);
    if (follow) {
      fly = null;
      setChase(null);
      const off = camera.position.clone().sub(controls.target).setLength(14);
      off.y = Math.max(off.y, 7);
      controls.target.copy(forklift.position);
      camera.position.copy(forklift.position).add(off);
      lastFollowPos.copy(forklift.position);
    }
  };
  $('speed').oninput = (e) => {
    ui.simSpeed = Number(e.target.value);
    $('speed-val').textContent = `${ui.simSpeed}×`;
  };
  $('btn-clear').onclick = () => dispatcher.cancelAll();
  $('btn-labels').onclick = () => {
    layout.labelGroup.visible = !layout.labelGroup.visible;
    toggle('btn-labels', layout.labelGroup.visible);
  };
  $('btn-lanes').onclick = () => {
    layout.lanes.visible = !layout.lanes.visible;
    toggle('btn-lanes', layout.lanes.visible);
  };
  // hide / show the side panel (remembered between visits)
  const hudToggle = $('hud-toggle');
  function setHud(open) {
    $('hud').classList.toggle('collapsed', !open);
    hudToggle.textContent = open ? '«' : '»';
    hudToggle.title = open ? 'Hide the side panel' : 'Show the side panel';
    try { localStorage.setItem('hudOpen', open ? '1' : '0'); } catch {}
  }
  hudToggle.onclick = () => setHud($('hud').classList.contains('collapsed'));
  try { if (localStorage.getItem('hudOpen') === '0') setHud(false); } catch {}

  $('btn-overview').onclick = () => {
    if (overview) flyTo(overview.pos, overview.target);
  };
  $('btn-topdown').onclick = () => {
    // fit the whole floor plan into the part of the screen the panel doesn't cover
    const b = layout.bounds;
    const hud = $('hud').classList.contains('collapsed') ? 0 : $('hud').getBoundingClientRect().right + 12;
    const free = Math.max(0.3, (innerWidth - hud) / innerWidth);
    const t = Math.tan(THREE.MathUtils.degToRad(camera.fov / 2));
    const w = (b.xMax - b.xMin) * 1.06, d = (b.zMax - b.zMin) * 1.06;
    const h = Math.max(d / 2 / t, w / 2 / (t * camera.aspect * free));
    const visibleW = 2 * h * t * camera.aspect;
    const target = layout.center.clone().add(new THREE.Vector3(-(hud / innerWidth / 2) * visibleW, 0, 0));
    flyTo(target.clone().add(new THREE.Vector3(0, h, 0.01)), target);
  };
  $('btn-chase').onclick = () => setChase(chase === forklift ? null : forklift);
  /** Third-person view behind w (the forklift or a person), or null to leave it. */
  function setChase(w) {
    chase = w || null;
    toggle('btn-chase', chase === forklift);
    tpvBar.hidden = !chase;
    if (chase) {
      tpvBar.innerHTML = `Third-person view: <b>${esc(actorName(chase))}</b> <button>Exit (Esc)</button>`;
      fly = null;
      follow = false;
      toggle('btn-follow', false);
    }
  }
  if (!line) $('station-section').hidden = true;
  $('btn-feed').onclick = () => {
    const to = dispatcher.stationTarget();
    const from = to && dispatcher.stationSource();
    const err = !to ? 'Robot pallet position is not free' : !from ? 'No full pallet in the racks' : dispatcher.add({ type: 'move', from, to });
    if (err) ui.log(err);
  };
  $('btn-ctu-hold').onclick = () => {
    line.ctu.hold = !line.ctu.hold;
    toggle('btn-ctu-hold', line.ctu.hold);
    ui.log(`CTU ${line.ctu.hold ? 'on hold: cartons back up on the conveyor' : 'released'}`);
  };
  let lineView = 0; // cycles: robot, conveyor end + CTU, CTU → AMR handover, production warehouse, palletizing
  const nViews = line?.pal ? 5 : 4;
  ui.lineView = (i) => {
    const v = i % nViews;
    if (v === 0) {
      const c = line.cells[0].robot.root.position;
      const target = new THREE.Vector3(c.x - 0.8, 0.8, c.z + 2);
      flyTo(target.clone().add(new THREE.Vector3(8.5, 6, -7)), target);
    } else if (v === 1) {
      const p = line.ctu.park;
      const target = new THREE.Vector3(p.x - 0.3, 1.2, p.z - 0.5);
      flyTo(target.clone().add(new THREE.Vector3(6.5, 4, -5.5)), target);
    } else if (v === 2) {
      const p = line.amr.spot;
      const target = new THREE.Vector3(p.x + 0.6, 1.3, p.z);
      flyTo(target.clone().add(new THREE.Vector3(7.5, 4.5, 4.5)), target);
    } else if (v === 4) {
      // palletizing: infeed conveyor, robot R2 and PAL-02
      const c = line.pal.robot.root.position;
      const target = new THREE.Vector3(c.x - 0.6, 0.8, c.z - 1.5);
      flyTo(target.clone().add(new THREE.Vector3(8, 6, 6)), target);
    } else {
      // inside the production warehouse, looking over the rack locations
      const P = layout.production;
      const b = P.bounds;
      const target = new THREE.Vector3((b.x0 + b.x1) / 2, 0.6, (b.z0 + b.z1) / 2);
      flyTo(new THREE.Vector3(b.x1 - 0.6, 8.2, b.z1 - 0.6), target);
    }
  };
  $('btn-station-view').onclick = () => ui.lineView(lineView++);
  $('tasks').addEventListener('click', (e) => {
    const id = Number(e.target.dataset?.cancel);
    if (id) dispatcher.cancel(id);
  });

  // ---------------------------------------------------------------- camera helpers
  function flyTo(pos, target) {
    setFollowOff();
    fly = { p0: camera.position.clone(), t0: controls.target.clone(), p1: pos.clone(), t1: target.clone(), k: 0 };
  }
  function setFollowOff() {
    follow = false;
    toggle('btn-follow', false);
    setChase(null);
  }
  function focusSlot(s, instant = false) {
    const target = s.pos.clone().add(new THREE.Vector3(0, 0.7, 0));
    const node = (s.graph ?? layout.graph).get(s.node).pos;
    const away = node.clone().sub(s.pos).setY(0).normalize();
    const side = new THREE.Vector3(-away.z, 0, away.x);
    // racks: stay inside the aisle (don't end up in the opposite rack)
    const back = s.kind === 'rack' ? cfg.aisleWidth / 2 + cfg.rackDepth / 2 + 1.3 : 5.5;
    const pos = target.clone().addScaledVector(away, back).addScaledVector(side, 2.2).add(new THREE.Vector3(0, 1.0, 0));
    if (instant) {
      camera.position.copy(pos);
      controls.target.copy(target);
    } else flyTo(pos, target);
  }
  ui.flyTo = (pos, target) => flyTo(pos, target);
  ui.saveOverview = () => (overview = { pos: camera.position.clone(), target: controls.target.clone() });

  // ---------------------------------------------------------------- per-frame
  const slotMat = (s) => {
    const m = layout.hitMats;
    const act = dispatcher?.active;
    if (s === moveSource || (!form.hidden && s === jf.from)) return m.source;
    if (!form.hidden && s === jf.to) return m.target;
    if (jf.mode && s.level === 1 && s.kind === 'rack' && jfCand.has(s)) return s === hovered ? m.selected : m.hover;
    if (s === selected) return m.selected;
    if (act && (s === act.from || s === act.to)) return m.target;
    if (s === hovered) return m.hover;
    return m.hidden;
  };

  function palSummary() {
    const P = line.pal;
    const c2 = P.ctu;
    const here = c2.atPark ? '<span class="badge full">AT PRODUCTION CONVEYOR</span>' : '<span class="badge res">AWAY</span>';
    return `CTU-2 ${here} · places ${c2.stored}/${c2.shelves.length}<br>${esc(c2.state)}
      <br>Infeed conveyor: ${P.infeed.items.length} cartons · Robot ${P.name}: ${esc(P.state)}
      ${P.slots.map((sl) => `<br>${sl.label}: ${sl.pallet ? statusBadge(sl) : sl.reserved ? '<span class="badge res">PALLET INCOMING</span>' : '—'}`).join('')}
      <br>${P.stacked} cartons palletized · ${P.pallets} pallets finished`;
  }

  ui.attachWorkers = (w) => (workers = w);
  /** People on foot in the rack warehouse: pallet jack operator, picker. */
  function peopleSummary() {
    return workers
      .map((w) => `${esc(w.name)}: ${esc(w.state)}${w.moved !== undefined ? ` · ${w.moved} pallets stored` : ''}${w.picked !== undefined ? ` · ${w.picked} items picked` : ''}`)
      .join('<br>');
  }

  function prodSummary() {
    const P = layout.production;
    const racks = P.slots.filter((s) => s.rack);
    const full = racks.filter((s) => s.rack.load).length;
    const used = line.operators.reduce((n, o) => n + o.used, 0);
    const shipped = line.prodBelt.shipped;
    const ops = line.operators.map((o) => `${o.name}: ${esc(o.state)}`).join('<br>');
    return `${racks.length} racks on incoming locations (${full} with cartons, ${racks.length - full} empty) · ${P.slots.length - racks.length}/${P.slots.length} free<br>${ops}<br>${used} cartons commissioned · ${shipped} collected by CTU-2`;
  }

  let jfCand = new Set();
  ui.update = (dt) => {
    simTime += dt * ui.simSpeed;
    jfCand = jf.mode ? new Set(jfCandidates(jf.mode)) : new Set();
    for (const s of layout.slots) s.hit.material = slotMat(s);

    if (fly) {
      fly.k = Math.min(1, fly.k + dt / 0.9);
      const e = fly.k < 0.5 ? 2 * fly.k * fly.k : 1 - Math.pow(-2 * fly.k + 2, 2) / 2;
      camera.position.lerpVectors(fly.p0, fly.p1, e);
      controls.target.lerpVectors(fly.t0, fly.t1, e);
      if (fly.k >= 1) fly = null;
    }
    if (chase) {
      // behind and above it, looking past it the way it faces (the forklift: its forks)
      const fl = chase === forklift;
      const root = fl ? forklift.root : chase.root;
      const pos = root.getWorldPosition(new THREE.Vector3());
      const fwd = root.getWorldDirection(new THREE.Vector3()).setY(0).normalize();
      const want = pos.clone().addScaledVector(fwd, fl ? -6.5 : -3.4).setY(fl ? 3.6 : 2.4);
      const look = pos.clone().addScaledVector(fwd, fl ? 3 : 2.2).setY(fl ? 1.2 : 1.1);
      const k = 1 - Math.exp(-dt * 3.5);
      camera.position.lerp(want, k);
      controls.target.lerp(look, k);
    }
    if (follow) {
      const d = forklift.position.clone().sub(lastFollowPos);
      camera.position.add(d);
      controls.target.add(d);
      lastFollowPos.copy(forklift.position);
    }

    uiTimer -= dt;
    if (uiTimer > 0) return;
    uiTimer = 0.2;
    jfRender();

    const rack = layout.rackSlots;
    const used = rack.filter((s) => s.pallet).length;
    const palUsed = layout.stationSlots.filter((s) => s.pallet).length;
    $('inventory').textContent =
      `${cfg.aisles.length} aisles · ${rack.length} rack locations · ${used} occupied (${Math.round((used / rack.length) * 100)}%) · pallet positions ${palUsed}/${layout.stationSlots.length}`;

    const node = layout.graph.get(forklift.node);
    $('status').innerHTML = `
      <div class="state">${esc(forklift.state)}</div>
      <div class="kv">
        <span>Near</span><span>${esc(node?.name ?? '—')}</span>
        <span>Load</span><span>${forklift.load ? `<span class="badge full">${esc(forklift.load.sku)}</span>` : '—'}</span>
        <span>Forks</span><span>${forklift.lift.toFixed(2)} m</span>
        <span>Driven</span><span>${forklift.odometer.toFixed(0)} m · ${dispatcher.completed} tasks done</span>
      </div>`;

    if (line) {
      const fill = Math.min(1, line.boxes.length / line.capacity);
      const ctu = line.ctu;
      const c = line.cells[0];
      const sl = c.slots[0];
      const e = layout.emptySlot;
      const incoming = [dispatcher.active, ...dispatcher.tasks].some((t) => t?.to === sl);
      const pal = sl.pallet
        ? statusBadge(sl)
        : incoming ? '<span class="badge res">PALLET INCOMING</span>'
        : forklift.load && sl.reserved ? '<span class="badge res">EMPTY LEAVING</span>' : '—';
      const ctuHere = ctu.atPark && !ctu.hold;
      $('station').innerHTML = `
        <div class="state">Robot: ${esc(line.cellState(c))}</div>
        <div class="kv">
          <span>${sl.label}</span><span>${pal}</span>
          <span>Conveyor</span><span>${line.boxes.length} cartons · ${line.running ? 'moving' : 'stopped'}
            <div class="bar"><i style="width:${Math.round(fill * 100)}%"></i></div></span>
          <span>CTU-1</span><span>${ctuHere ? '<span class="badge full">AT CONVEYOR END</span>' : '<span class="badge res">AWAY</span>'}
            <br>${esc(ctu.state)}<br>places ${ctu.stored}/${ctu.shelves.length} filled</span>
          <span>AMR</span><span>${line.amr.present ? '<span class="badge full">AT HANDOVER</span>' : '<span class="badge res">IN PRODUCTION</span>'}
            <br>${esc(line.amr.state)}<br>${line.amr.delivered} cartons delivered · ${line.amr.trips} trips</span>
          <span>Production</span><span>${prodSummary()}</span>
          <span>Empties</span><span>${e ? statusBadge(e) : '—'}</span>
          <span>Total</span><span>${line.picked} cartons depalletized</span>
          ${line.pal ? `<span>Palletizing</span><span>${palSummary()}</span>` : ''}
          ${workers.length ? `<span>On foot</span><span>${peopleSummary()}</span>` : ''}
        </div>`;
    }

    const items = [];
    if (dispatcher.active) items.push(`<li class="active">▶ ${esc(dispatcher.active.text)}</li>`);
    for (const t of dispatcher.tasks) items.push(`<li>${esc(t.text)}<button data-cancel="${t.id}">×</button></li>`);
    const html = items.join('') || '<li class="muted">No tasks</li>';
    if (html !== lastTasksHtml) $('tasks').innerHTML = lastTasksHtml = html;

    renderSelection(false);
  };

  ui.attach = (d) => {
    dispatcher = d;
    renderSelection(true);
    // URL options, e.g. ?auto&speed=3
    const q = new URLSearchParams(location.search);
    if (q.has('auto')) $('btn-auto').click();
    if (q.has('station') && line) setTimeout(() => $('btn-station-view').click());
    const view = { ctu: 1, amr: 2, prod: 3, pal: 4 }[q.get('view')];
    if (view && line) setTimeout(() => ((lineView = view + 1), ui.lineView(view)));
    const focus = layout.slotByLabel.get((q.get('focus') || '').toUpperCase());
    if (focus) setTimeout(() => (select(focus), focusSlot(focus, true)));
    if (q.has('speed')) {
      $('speed').value = q.get('speed');
      $('speed').dispatchEvent(new Event('input'));
    }
  };

  return ui;
}
