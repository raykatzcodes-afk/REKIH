// Picture-in-picture: a small box in the bottom-right corner that shows another window or screen
// live (Spotify, a game you idle in) or one of the workspace's own tabs (still usable inside it).
// Uses page globals from app.js at call time: workspace, tabs, save, el, renderTabs, fitTerm.
'use strict';

const Pip = (() => {
  const { findSource, clampPip } = window.Layout;
  const MIN_W = 200, MIN_H = 120;
  let box, title, stage, video, note, grip, stream = null, tabRun = null;

  function state() {
    if (!workspace.pip) workspace.pip = { open: false, w: 420, h: 260, right: 16, bottom: 16 };
    return workspace.pip;
  }

  function build() {
    box = el('div', 'pip');
    box.hidden = true;
    const head = el('div', 'pip-head');
    title = el('span', 'pip-title', '');
    const change = iconButton('⇄', 'Show something else', () => openPicker());
    const fold = iconButton('▁', 'Fold to a small bar (click the bar to open it again)', () => setFolded(!state().folded));
    const close = iconButton('×', 'Close picture-in-picture', () => closePip());
    head.append(title, el('span', 'grow'), change, fold, close);
    stage = el('div', 'pip-stage');
    video = el('video');
    video.muted = true;
    video.autoplay = true;
    video.playsInline = true;
    note = el('div', 'pip-note');
    note.hidden = true;
    grip = el('div', 'pip-grip');
    grip.title = 'Drag to resize';
    stage.append(video, note);
    box.append(head, stage, grip);
    document.body.appendChild(box);

    // Move: drag the title bar. Size: drag the top-left corner (the box stays tied to bottom-right).
    head.addEventListener('pointerdown', (e) => {
      if (e.target.closest('button')) return;
      if (state().folded) return; // a click on the folded bar opens it (below)
      drag(e, head, (dx, dy, s0) => ({ right: s0.right - dx, bottom: s0.bottom - dy }), 'drag-tab');
    });
    head.addEventListener('click', (e) => { if (!e.target.closest('button') && state().folded) setFolded(false); });
    grip.addEventListener('pointerdown', (e) => drag(e, grip, (dx, dy, s0) => ({ w: s0.w - dx, h: s0.h - dy }), 'drag-nw'));
    window.addEventListener('resize', () => place());
  }

  function drag(e, handle, change, cursor) {
    e.preventDefault();
    handle.setPointerCapture(e.pointerId);
    const s0 = { ...state() };
    const sx = e.clientX, sy = e.clientY;
    document.body.classList.add('dragging', cursor);
    const move = (ev) => { Object.assign(state(), change(ev.clientX - sx, ev.clientY - sy, s0)); place(); };
    const up = () => {
      handle.removeEventListener('pointermove', move);
      handle.removeEventListener('pointerup', up);
      handle.removeEventListener('pointercancel', up);
      document.body.classList.remove('dragging', cursor);
      save();
      if (tabRun) fitTerm(tabRun);
    };
    handle.addEventListener('pointermove', move);
    handle.addEventListener('pointerup', up);
    handle.addEventListener('pointercancel', up);
  }

  function place() {
    const s = state();
    Object.assign(s, clampPip(s, { width: window.innerWidth, height: window.innerHeight - 40 }, MIN_W, MIN_H));
    box.style.right = s.right + 'px';
    box.style.bottom = s.bottom + 'px';
    box.style.width = s.w + 'px';
    box.style.height = s.folded ? '' : s.h + 'px';
    box.classList.toggle('folded', !!s.folded);
  }

  function setFolded(f) {
    state().folded = f;
    place();
    save();
    if (!f && tabRun) requestAnimationFrame(() => fitTerm(tabRun));
  }

  function show(name) {
    box.hidden = false;
    title.textContent = name;
    title.title = name;
    place();
  }

  function message(text, withPick) {
    note.replaceChildren(el('div', '', text));
    if (withPick) {
      const b = el('button', 'ghost', 'Pick something to show');
      b.addEventListener('click', () => openPicker());
      note.appendChild(b);
    }
    note.hidden = false;
  }

  function stopAll() {
    if (stream) { stream.getTracks().forEach((t) => t.stop()); stream = null; }
    video.srcObject = null;
    video.hidden = true;
    note.hidden = true;
    if (tabRun) releaseTab();
  }

  // ----- a window or a screen -----
  async function showWindow(src) {
    stopAll();
    const s = state();
    s.open = true;
    s.source = { kind: 'window', id: src.id, name: src.name };
    show(src.name);
    save();
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: false,
        video: { mandatory: { chromeMediaSource: 'desktop', chromeMediaSourceId: src.id, maxFrameRate: 30 } },
      });
    } catch (err) {
      message(`Cannot show "${src.name}": ${err.message}`, true);
      return;
    }
    video.srcObject = stream;
    video.hidden = false;
    // The window was closed: say so instead of a frozen picture.
    stream.getVideoTracks()[0].addEventListener('ended', () => {
      video.hidden = true;
      message(`"${src.name}" was closed.`, true);
    });
  }

  // ----- one of the workspace's tabs: its page moves into the box and keeps running -----
  function showTab(r) {
    stopAll();
    const s = state();
    s.open = true;
    s.source = { kind: 'tab', id: r.tab.id };
    tabRun = r;
    r.pip = true;
    stage.appendChild(r.el);
    r.el.classList.add('shown');
    show(r.tab.title);
    renderTabs(r.pane);
    save();
    requestAnimationFrame(() => fitTerm(r));
  }

  function releaseTab() {
    const r = tabRun;
    tabRun = null;
    r.pip = false;
    r.pane.body.appendChild(r.el);
    renderTabs(r.pane);
    requestAnimationFrame(() => fitTerm(r));
  }

  function closePip() {
    stopAll();
    state().open = false;
    box.hidden = true;
    save();
  }

  // ----- the picker -----
  async function openPicker() {
    const sheet = el('div', 'pip-picker');
    const panel = el('div', 'pip-panel');
    const head = el('div', 'pip-panel-head', 'Picture-in-picture: what should it show?');
    const x = iconButton('×', 'Cancel', () => sheet.remove());
    head.appendChild(x);
    const body = el('div', 'pip-panel-body', 'Looking for windows…');
    panel.append(head, body);
    sheet.appendChild(panel);
    sheet.addEventListener('pointerdown', (e) => { if (e.target === sheet) sheet.remove(); });
    sheet.addEventListener('keydown', (e) => { if (e.key === 'Escape') sheet.remove(); });
    document.body.appendChild(sheet);
    sheet.tabIndex = -1;
    sheet.focus();

    let sources = [];
    try { sources = await W.pipSources(); } catch (err) { body.textContent = 'Could not list windows: ' + err.message; }
    body.replaceChildren();
    const section = (name, items) => {
      if (!items.length) return;
      body.appendChild(el('div', 'pip-section', name));
      const grid = el('div', 'pip-grid');
      items.forEach((it) => grid.appendChild(it));
      body.appendChild(grid);
    };
    const card = (label, thumb, icon, onPick, extra) => {
      const c = el('button', 'pip-card');
      const pic = el('div', 'pip-thumb');
      if (thumb) { const img = el('img'); img.src = thumb; pic.appendChild(img); } else pic.appendChild(el('span', '', extra || ''));
      const cap = el('div', 'pip-cap');
      if (icon) { const i = el('img', 'pip-icon'); i.src = icon; cap.appendChild(i); }
      cap.appendChild(el('span', '', label));
      c.title = label;
      c.append(pic, cap);
      c.addEventListener('click', () => { sheet.remove(); onPick(); });
      return c;
    };
    // The workspace's own tabs first: only a few, and easy to miss below a long list of windows.
    const own = [...tabs.values()].filter((r) => !r.pip);
    section('Tabs in this workspace', own.map((r) => card(r.tab.title, null, null, () => showTab(r),
      { browser: '◎', editor: '{ }' }[r.tab.kind] || '>_')));
    section('Windows', sources.filter((s) => !s.screen).map((s) => card(s.name, s.thumb, s.icon, () => showWindow(s))));
    section('Whole screens', sources.filter((s) => s.screen).map((s) => card(s.name, s.thumb, null, () => showWindow(s))));
    if (!body.children.length) body.textContent = 'Nothing to show: no other windows are open.';
  }

  // ----- start: bring back what was showing last time -----
  async function restore() {
    const s = state();
    place();
    if (!s.open || !s.source) return;
    if (s.source.kind === 'tab') {
      const r = tabs.get(s.source.id);
      if (r) showTab(r);
      else closePip();
      return;
    }
    show(s.source.name);
    let sources = [];
    try { sources = await W.pipSources(); } catch { /* listed as not found below */ }
    const found = findSource(sources, s.source);
    if (found) showWindow(found);
    else { video.hidden = true; message(`"${s.source.name}" is not open right now.`, true); }
  }

  // The pane a tab came from shows where it went, with a way to bring it back.
  function paneNote(r) {
    const n = el('div', 'empty pip-away');
    n.appendChild(el('div', '', `"${r.tab.title}" is in the picture-in-picture box.`));
    const b = el('button', 'ghost', 'Bring it back here');
    b.addEventListener('click', () => closePip());
    n.appendChild(b);
    return n;
  }

  return {
    init() { build(); restore(); },
    toggle() { if (box.hidden) openPicker(); else closePip(); },
    open: openPicker,
    showTab,
    closeIfTab(r) { if (tabRun === r) closePip(); },
    paneNote,
  };
})();
