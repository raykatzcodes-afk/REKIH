// VSMicro: a tab that shows what a WinForms form or user control looks like, the way Visual Studio's
// designer does, without the designer. Pick a .cs file; REKIH renders the form from the project's
// last build (src/vsmicro) and shows the picture, the control tree, and any warnings. Auto mode
// renders again whenever the project is rebuilt. Blazor components (.razor) work the same way, with
// their HTML elements as the tree.
'use strict';

class VsMicroTab {
  // tab: the saved tab object { file, zoom, auto, tree }
  // hooks: { onChange, openCode(file) }
  constructor(hostEl, tab, hooks) {
    this.tab = tab;
    this.hooks = hooks;
    if (tab.zoom == null) tab.zoom = 'fit';
    if (tab.auto == null) tab.auto = true;
    if (tab.tree == null) tab.tree = true;
    this.res = null;
    this.busy = false;
    this.builtAt = 0;

    this.el = div('vsm');
    const bar = div('vsm-bar');
    this.title = div('vsm-title');
    this.title.append(span('vsm-brand', 'VSMicro'));
    this.fileLabel = span('vsm-file', '');
    this.title.append(this.fileLabel);
    this.renderBtn = btn('⟳ Render', 'Render the form again from the last build (F5)', () => this.render());
    this.buildBtn = btn('Build', 'dotnet build the project, then render (Ctrl+Shift+B)', () => this.build());
    this.autoBtn = btn('Auto', 'Render again by itself whenever the project is rebuilt', () => {
      tab.auto = !tab.auto; this.syncButtons(); this.hooks.onChange();
    });
    this.zoomSel = document.createElement('select');
    this.zoomSel.className = 'vsm-zoom';
    this.zoomSel.title = 'Zoom';
    for (const [v, t] of [['fit', 'Fit'], ['0.5', '50%'], ['1', '100%'], ['1.5', '150%'], ['2', '200%']]) {
      const o = document.createElement('option'); o.value = v; o.textContent = t; this.zoomSel.appendChild(o);
    }
    this.zoomSel.addEventListener('change', () => { tab.zoom = this.zoomSel.value; this.layout(); this.hooks.onChange(); });
    this.treeBtn = btn('Controls', 'Show or hide the control tree', () => {
      tab.tree = !tab.tree; this.syncButtons(); this.hooks.onChange(); requestAnimationFrame(() => this.layout());
    });
    bar.append(this.title,
      btn('Open…', 'Pick a form or user control (.cs), or a Blazor component (.razor)', () => this.pick()),
      this.renderBtn, this.buildBtn, this.autoBtn, this.zoomSel, this.treeBtn,
      btn('Code', 'Open the file in an editor tab', () => { if (tab.file) this.hooks.openCode(tab.file); }));

    const body = div('vsm-body');
    this.stage = div('vsm-stage');
    this.stage.tabIndex = 0;
    this.frame = div('vsm-frame');
    this.img = document.createElement('img');
    this.img.alt = 'Rendered form';
    this.img.draggable = false;
    this.hi = div('vsm-hi');
    this.frame.append(this.img, this.hi);
    this.msg = div('vsm-msg');
    this.stage.append(this.frame, this.msg);
    this.side = div('vsm-side');
    this.side.tabIndex = 0;
    body.append(this.stage, this.side);

    this.warn = div('vsm-warn');
    this.status = div('vsm-status');
    this.el.append(bar, body, this.warn, this.status);
    hostEl.appendChild(this.el);

    this.el.addEventListener('keydown', (e) => {
      if (e.key === 'F5') { e.preventDefault(); this.render(); }
      if (e.ctrlKey && e.shiftKey && e.key.toLowerCase() === 'b') { e.preventDefault(); this.build(); }
    });
    this.img.addEventListener('load', () => this.layout());
    new ResizeObserver(() => this.layout()).observe(this.stage);
    this.stage.addEventListener('click', (e) => this.pickAt(e));

    this.syncButtons();
    this.show();
    if (tab.file) this.render();
    else this.message('Open a WinForms form or user control (.cs), or a Blazor component (.razor).\nVSMicro draws it from the project\'s last build, like the Visual Studio designer.');
    this.poll = setInterval(() => this.checkBuild(), 2000);
  }

  dispose() { clearInterval(this.poll); }

  // One line for the overseer: what is shown and whether it rendered.
  summary() {
    const r = this.res;
    if (!this.tab.file) return 'nothing open';
    if (!r) return 'rendering';
    if (!r.ok) return 'failed: ' + String(r.error || '').split('\n')[0].slice(0, 200);
    return `${r.class} ${r.kind} ${r.width}x${r.height}, ${r.controls} controls, build of ${r.builtAt}` +
      ((r.warnings || []).length ? '; warnings: ' + r.warnings.join(' ').slice(0, 300) : '');
  }

  async pick() {
    const start = this.tab.file ? this.tab.file.replace(/[\\/][^\\/]*$/, '') : '~/Projects';
    const f = await window.ws.files.pickFile(start, [{ name: 'Forms and Blazor components', extensions: ['cs', 'razor'] }]);
    if (f) this.load(f);
  }

  load(file) {
    this.tab.file = file;
    this.res = null;
    this.hooks.onChange();
    this.show();
    this.render();
  }

  async render() {
    if (!this.tab.file || this.busy) return;
    this.busy = true;
    this.syncButtons();
    const first = !this.res;
    if (first) this.message('Rendering… (the first time, REKIH builds its renderer: about 20 s)');
    const t0 = performance.now();
    const res = await window.ws.vsmicro.render(this.tab.file);
    res.ms = Math.round(performance.now() - t0);
    this.busy = false;
    this.res = res;
    const asm = await window.ws.vsmicro.assembly(this.tab.file);
    this.builtAt = asm ? asm.mtimeMs : 0;
    this.show();
  }

  async build() {
    if (!this.tab.file || this.busy) return;
    this.busy = true;
    this.syncButtons();
    this.statusText('Building ' + baseOf(this.tab.file) + '’s project…');
    const r = await window.ws.vsmicro.build(this.tab.file);
    this.busy = false;
    if (!r.ok) {
      this.syncButtons();
      this.res = { ok: false, error: 'The build failed' + (r.project ? ` (${baseOf(r.project)})` : '') + ':\n' + (r.error || r.output || ''), warnings: [] };
      this.show();
      return;
    }
    await this.render();
  }

  // Auto mode: render again when the project's build output changes.
  async checkBuild() {
    if (!this.tab.auto || !this.tab.file || this.busy || !this.el.isConnected || !this.el.offsetParent) return;
    const asm = await window.ws.vsmicro.assembly(this.tab.file);
    if (asm && this.builtAt && asm.mtimeMs > this.builtAt + 500) this.render();
  }

  message(text) {
    this.msg.textContent = text;
    this.msg.hidden = false;
    this.frame.hidden = true;
  }

  statusText(text) { this.status.textContent = text; }

  syncButtons() {
    this.autoBtn.classList.toggle('on', !!this.tab.auto);
    this.treeBtn.classList.toggle('on', !!this.tab.tree);
    this.side.hidden = !this.tab.tree;
    this.zoomSel.value = this.tab.zoom;
    this.renderBtn.disabled = this.buildBtn.disabled = this.busy || !this.tab.file;
    this.el.classList.toggle('busy', this.busy);
  }

  show() {
    this.syncButtons();
    const f = this.tab.file;
    this.fileLabel.textContent = f ? baseOf(f) : '';
    this.fileLabel.title = f || '';
    const r = this.res;
    this.warn.replaceChildren();
    this.side.replaceChildren();
    if (!r) return;
    for (const w of r.warnings || []) this.warn.appendChild(div('vsm-w', '⚠ ' + w));
    if (!r.ok) {
      this.message(r.error || 'Could not render this file.');
      this.msg.classList.add('err');
      this.statusText(f);
      return;
    }
    this.msg.classList.remove('err');
    this.msg.hidden = true;
    this.frame.hidden = false;
    this.img.src = r.image;
    const parts = [r.class, r.kind, `${r.width}×${r.height}`, `${r.controls} ${r.razor ? 'elements' : 'controls'}`,
      r.razor ? (r.layout ? `in ${r.layout}` : '') : r.mode === 'constructor' ? 'ran its constructor' : 'InitializeComponent only',
      `build of ${r.builtAt}`, r.razor ? '' : r.arch === 'x86' ? '32-bit' : '64-bit', `${r.ms} ms`].filter(Boolean);
    this.statusText(parts.join('  ·  '));
    this.status.title = r.assembly || '';
    this.side.append(div('vsm-side-head', `${r.razor ? 'Elements' : 'Controls'} (${r.controls})`), this.treeEl(r.tree, 0, 0, 0));
  }

  // The control tree; hovering a row outlines that control on the picture.
  treeEl(n, ox, oy, depth) {
    const box = div('vsm-node');
    const x = depth === 0 ? 0 : ox + n.x, y = depth === 0 ? 0 : oy + n.y;
    const row = div('vsm-row' + (n.visible ? '' : ' hidden-ctl'));
    row.style.paddingLeft = 6 + depth * 12 + 'px';
    row.append(span('vsm-type', n.type));
    // The variable it shows, or what it does ("onclick: Start()").
    if (n.vars) row.append(span(/^[\w-]+: /.test(n.vars[0]) ? 'vsm-does' : 'vsm-var', n.vars.join(' / ')));
    row.append(span('vsm-name', n.name || ''), span('vsm-text', n.text ? `“${n.text}”` : ''));
    row.title = `${n.type} ${n.name}\n${n.w}×${n.h} at ${x},${y}${n.visible ? '' : '\n(hidden)'}${n.uses ? '\n' + n.uses.join('\n') + '\nin ' + n.file : ''}`;
    const rect = { x, y, w: n.w, h: n.h };
    row.addEventListener('mouseenter', () => this.highlight(rect));
    row.addEventListener('mouseleave', () => this.highlight(null));
    row.addEventListener('click', () => this.select(row));
    row._rect = rect;
    row._node = n;
    box.appendChild(row);
    // Child positions are relative to the parent's client area: close enough for an outline.
    for (const c of n.children || []) box.appendChild(this.treeEl(c, x, y, depth + 1));
    return box;
  }

  highlight(rect, keep) {
    if (keep) this.kept = rect;
    const r = rect || this.kept;
    if (!r) { this.hi.hidden = true; return; }
    const s = this.scale || 1;
    Object.assign(this.hi.style, { left: r.x * s + 'px', top: r.y * s + 'px', width: r.w * s + 'px', height: r.h * s + 'px' });
    this.hi.hidden = false;
  }

  // Clicking the picture selects the smallest control under the pointer in the tree.
  pickAt(e) {
    if (!this.res || !this.res.ok || !this.frame.contains(e.target)) return;
    const box = this.img.getBoundingClientRect();
    const px = (e.clientX - box.left) / (this.scale || 1), py = (e.clientY - box.top) / (this.scale || 1);
    let best = null;
    for (const row of this.side.querySelectorAll('.vsm-row')) {
      const r = row._rect;
      if (px >= r.x && py >= r.y && px < r.x + r.w && py < r.y + r.h && (!best || r.w * r.h <= best._rect.w * best._rect.h)) best = row;
    }
    this.select(best);
    if (best) best.scrollIntoView({ block: 'nearest' });
  }

  // What Find in files starts from: the last part of the selected element's variable
  // (State.SerialNumber -> SerialNumber), or a WinForms control's name.
  searchSeed() {
    const row = this.side.querySelector('.vsm-row.sel');
    const name = row ? String((row._node.vars || [row._node.file ? '' : this.res.razor ? '' : row._node.name])[0] || '') : '';
    return { file: this.tab.file, text: (/([\p{L}\p{N}_]+)(?:\(\))?$/u.exec(name) || [])[1] || '' };
  }

  select(row) {
    for (const r of this.side.querySelectorAll('.vsm-row.sel')) r.classList.remove('sel');
    if (!row) return;
    row.classList.add('sel');
    this.highlight(row._rect, true);
    const n = row._node;
    if (n.vars) this.statusText(`${n.uses.join('  ·  ')}  ·  ${n.file}  ·  Ctrl+Shift+F finds it in the project`);
  }

  layout() {
    if (!this.res || !this.res.ok) return;
    const w = this.res.width, h = this.res.height;
    let s = Number(this.tab.zoom);
    if (this.tab.zoom === 'fit') {
      const pad = 32;
      s = Math.min(1, (this.stage.clientWidth - pad) / w, (this.stage.clientHeight - pad) / h);
      if (!(s > 0)) s = 1;
    }
    this.scale = s;
    this.img.style.width = w * s + 'px';
    this.img.style.height = h * s + 'px';
    this.frame.style.width = w * s + 'px';
    this.frame.style.height = h * s + 'px';
    this.highlight(null);
  }
}

function div(cls, text) { const e = document.createElement('div'); e.className = cls; if (text != null) e.textContent = text; return e; }
function span(cls, text) { const e = document.createElement('span'); e.className = cls; e.textContent = text; return e; }
function btn(text, title, onClick) {
  const b = document.createElement('button');
  b.className = 'vsm-btn'; b.textContent = text; b.title = title;
  b.addEventListener('click', onClick);
  return b;
}
function baseOf(p) { return String(p).split(/[\\/]/).pop(); }
