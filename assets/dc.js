/* Munch Hunch – mini runtime: template + state -> DOM (small virtual DOM, in-place patching) */
(function () {
  'use strict';
  var SVG = 'http://www.w3.org/2000/svg';

  /* ---------- component base ---------- */
  function DCLogic(props) { this.props = props || {}; this.state = {}; }
  DCLogic.prototype.setState = function (o, cb) {
    var n = typeof o === 'function' ? o(this.state, this.props) : o;
    if (n) { for (var k in n) this.state[k] = n[k]; }
    if (cb) (this._cbs = this._cbs || []).push(cb);
    schedule(this);
  };
  DCLogic.prototype.forceUpdate = function () { schedule(this); };
  window.DCLogic = DCLogic;

  function schedule(c) {
    if (!c._mounted || c._queued) return;
    c._queued = true;
    Promise.resolve().then(function () { c._queued = false; c._render(); });
  }

  /* ---------- value lookup ---------- */
  var HOLE = /\{\{([\s\S]*?)\}\}/g;
  function look(path, scope) {
    path = path.trim();
    if (path === 'true') return true;
    if (path === 'false') return false;
    if (path === 'null' || path === 'undefined') return undefined;
    if (/^-?\d+(\.\d+)?$/.test(path)) return parseFloat(path);
    var neg = false;
    if (path.charAt(0) === '!') { neg = true; path = path.slice(1).trim(); }
    var v = scope, parts = path.split('.');
    for (var i = 0; i < parts.length; i++) {
      if (v == null) { v = undefined; break; }
      v = v[parts[i]];
    }
    return neg ? !v : v;
  }
  function isWhole(str) { var m = /^\s*\{\{([\s\S]*?)\}\}\s*$/.exec(str); return m ? m[1] : null; }
  function interp(parts, scope) {
    var s = '';
    for (var i = 0; i < parts.length; i++) {
      var p = parts[i];
      if (typeof p === 'string') s += p;
      else { var v = look(p.p, scope); s += (v == null ? '' : v); }
    }
    return s;
  }
  function split(str) {
    var out = [], last = 0, m;
    HOLE.lastIndex = 0;
    while ((m = HOLE.exec(str))) {
      if (m.index > last) out.push(str.slice(last, m.index));
      out.push({ p: m[1] });
      last = m.index + m[0].length;
    }
    if (last < str.length) out.push(str.slice(last));
    return out;
  }

  /* ---------- template compiler: DOM node -> function(scope) -> vnode[] ---------- */
  function compileList(nodes) {
    var fns = [];
    for (var i = 0; i < nodes.length; i++) {
      var f = compileNode(nodes[i]);
      if (f) fns.push(f);
    }
    return function (scope) {
      var out = [];
      for (var i = 0; i < fns.length; i++) out.push(fns[i](scope));
      return out;
    };
  }
  function kidsOf(node) {
    var src = node.tagName && node.tagName.toLowerCase() === 'template' ? node.content : node;
    return Array.prototype.slice.call(src.childNodes);
  }

  function compileNode(node) {
    if (node.nodeType === 3) {
      var txt = node.nodeValue;
      if (txt.indexOf('{{') < 0) return function () { return { k: 't', s: txt }; };
      var parts = split(txt);
      return function (scope) { return { k: 't', s: interp(parts, scope) }; };
    }
    if (node.nodeType !== 1) return null;
    var tag = node.tagName.toLowerCase();

    if (tag === 'sc-if') {
      var cond = isWhole(node.getAttribute('value') || '');
      var inner = compileList(kidsOf(node));
      return function (scope) {
        var on = cond != null ? look(cond, scope) : false;
        return { k: 'f', kids: on ? inner(scope) : [] };
      };
    }
    if (tag === 'sc-for') {
      var lp = isWhole(node.getAttribute('list') || '');
      var as = node.getAttribute('as') || 'item';
      var idxName = node.getAttribute('index');
      var body = compileList(kidsOf(node));
      return function (scope) {
        var list = (lp != null ? look(lp, scope) : null) || [];
        var kids = [];
        for (var i = 0; i < list.length; i++) {
          var sc = Object.create(scope);
          sc[as] = list[i];
          if (idxName) sc[idxName] = i;
          kids.push({ k: 'f', kids: body(sc) });
        }
        return { k: 'f', kids: kids };
      };
    }

    var ns = node.namespaceURI === SVG ? SVG : null;
    var stat = {}, dyn = [], evs = [];
    for (var i = 0; i < node.attributes.length; i++) {
      var a = node.attributes[i], name = a.name, val = a.value;
      if (/^on[A-Za-z]/.test(name) && isWhole(val) != null) {
        evs.push({ n: name.slice(2).toLowerCase(), p: isWhole(val) });
      } else if (val.indexOf('{{') >= 0) {
        dyn.push({ n: name, w: isWhole(val), parts: split(val) });
      } else stat[name] = val;
    }
    var kidsFn = compileList(kidsOf(node));
    var isTpl = tag === 'template';
    return function (scope) {
      var attrs = {}, k;
      for (k in stat) attrs[k] = stat[k];
      for (var i = 0; i < dyn.length; i++) {
        var d = dyn[i], v;
        if (d.w != null) {
          v = look(d.w, scope);
          if (v == null) continue;           // undefined / null: attribute absent
          if (d.n === 'disabled' || d.n === 'hidden' || d.n === 'checked' || d.n === 'selected' || d.n === 'readonly') {
            if (v === false || v === 'false') continue;
            v = '';
          } else v = String(v);
        } else v = interp(d.parts, scope);
        attrs[d.n] = v;
      }
      var ev = {};
      for (var j = 0; j < evs.length; j++) {
        var f = look(evs[j].p, scope);
        if (typeof f === 'function') ev[evs[j].n] = f;
      }
      return { k: 'e', tag: tag, ns: ns, attrs: attrs, ev: ev, kids: isTpl ? [] : kidsFn(scope) };
    };
  }

  /* ---------- DOM creation / patching ---------- */
  function setAttr(el, name, val) {
    var tag = el.tagName;
    if (name === 'value' && (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT')) {
      if (el.value !== val) el.value = val;
      el.setAttribute('value', val);
      return;
    }
    try { el.setAttribute(name, val); } catch (e) { }
  }
  function delAttr(el, name) {
    var tag = el.tagName;
    if (name === 'value' && (tag === 'INPUT' || tag === 'TEXTAREA')) { el.value = ''; }
    el.removeAttribute(name);
  }
  function bindEvents(el, ev) {
    var h = el.__h || (el.__h = {});
    for (var n in ev) {
      if (!h[n]) {
        (function (n) { el.addEventListener(n, function (e) { var f = el.__h[n]; if (f) f(e); }); })(n);
      }
    }
    // replace the whole handler table so removed handlers stop firing
    var next = {};
    for (var m in ev) next[m] = ev[m];
    for (var o in h) if (!next[o]) next[o] = null;
    el.__h = next;
  }

  function create(v, parent, before) {
    if (v.k === 't') {
      v.dom = document.createTextNode(v.s);
      parent.insertBefore(v.dom, before);
    } else if (v.k === 'e') {
      var el = v.ns ? document.createElementNS(v.ns, v.tag) : document.createElement(v.tag);
      v.dom = el;
      for (var n in v.attrs) setAttr(el, n, v.attrs[n]);
      bindEvents(el, v.ev);
      for (var i = 0; i < v.kids.length; i++) create(v.kids[i], el, null);
      parent.insertBefore(el, before);
    } else {
      v.s = document.createComment('');
      v.e = document.createComment('');
      parent.insertBefore(v.s, before);
      for (var j = 0; j < v.kids.length; j++) create(v.kids[j], parent, before);
      parent.insertBefore(v.e, before);
    }
  }
  function first(v) { return v.k === 'f' ? v.s : v.dom; }
  function last(v) { return v.k === 'f' ? v.e : v.dom; }
  function remove(v, parent) {
    if (v.k !== 'f') { parent.removeChild(v.dom); return; }
    var n = v.s, stop = v.e.nextSibling, nx;
    while (n && n !== stop) { nx = n.nextSibling; parent.removeChild(n); n = nx; }
  }
  function patchList(parent, oldK, newK, endRef) {
    var m = Math.min(oldK.length, newK.length), i;
    for (i = 0; i < m; i++) patch(oldK[i], newK[i], parent);
    for (i = m; i < newK.length; i++) create(newK[i], parent, endRef);
    for (i = m; i < oldK.length; i++) remove(oldK[i], parent);
  }
  function patch(o, n, parent) {
    if (o.k !== n.k || (o.k === 'e' && (o.tag !== n.tag))) {
      create(n, parent, first(o));
      remove(o, parent);
      return;
    }
    if (n.k === 't') {
      n.dom = o.dom;
      if (o.s !== n.s) n.dom.nodeValue = n.s;
    } else if (n.k === 'e') {
      var el = n.dom = o.dom, a;
      for (a in n.attrs) if (o.attrs[a] !== n.attrs[a]) setAttr(el, a, n.attrs[a]);
      for (a in o.attrs) if (!(a in n.attrs)) delAttr(el, a);
      bindEvents(el, n.ev);
      patchList(el, o.kids, n.kids, null);
    } else {
      n.s = o.s; n.e = o.e;
      patchList(parent, o.kids, n.kids, n.e);
    }
  }

  /* ---------- mount ---------- */
  window.DC = {
    mount: function (Component) {
      var tpl = document.getElementById('tpl');
      var root = document.getElementById('app');
      var build = compileList(Array.prototype.slice.call(tpl.content.childNodes));
      var comp = new Component({});
      var tree = null;
      comp._render = function () {
        var vals = comp.renderVals() || {};
        var next = { k: 'f', kids: build(vals) };
        if (!tree) { create(next, root, null); }
        else { patch(tree, next, root); }
        tree = next;
        var cbs = comp._cbs; comp._cbs = null;
        if (cbs) cbs.forEach(function (f) { try { f(); } catch (e) { console.error(e); } });
        if (comp._didMount) { if (comp.componentDidUpdate) { try { comp.componentDidUpdate(); } catch (e) { console.error(e); } } }
      };
      comp._mounted = true;
      comp._render();
      comp._didMount = true;
      if (comp.componentDidMount) { try { comp.componentDidMount(); } catch (e) { console.error(e); } }
      // coming back through the browser's back button: start the screen fresh
      window.addEventListener('pageshow', function (ev) { if (ev.persisted) location.reload(); });
      window.__screen = comp;
    }
  };
})();
