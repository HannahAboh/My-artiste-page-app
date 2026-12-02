// Adds an eye button to every password box so people can see what they typed, and hide it again.
(() => {
  const EYE = '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/></svg>';
  const SHUT = '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 3l18 18"/><path d="M10.6 5.1A10.8 10.8 0 0 1 12 5c6.4 0 10 7 10 7a17.6 17.6 0 0 1-3.2 4.1M6.6 6.6C3.9 8.4 2 12 2 12s3.6 7 10 7c1.9 0 3.6-.6 5-1.5"/><path d="M9.9 9.9a3 3 0 0 0 4.2 4.2"/></svg>';
  const css = document.createElement("style");
  css.textContent = ".pw-wrap{position:relative;display:block}.pw-wrap input{width:100%;padding-right:52px!important}" +
    ".pw-eye{position:absolute;right:6px;top:50%;transform:translateY(-50%);width:40px;height:40px;border:0;border-radius:10px;background:transparent;color:inherit;opacity:.6;display:grid;place-items:center;cursor:pointer;padding:0}" +
    ".pw-eye:hover,.pw-eye:focus-visible{opacity:1}.pw-eye:focus-visible{outline:2px solid currentColor;outline-offset:1px}";
  document.head.appendChild(css);

  function add(input) {
    if (input.dataset.pwEye) return;
    input.dataset.pwEye = "1";
    const wrap = document.createElement("span");
    wrap.className = "pw-wrap";
    input.parentNode.insertBefore(wrap, input);
    wrap.appendChild(input);
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "pw-eye";
    const show = on => {
      input.type = on ? "text" : "password";
      btn.innerHTML = on ? SHUT : EYE;
      btn.setAttribute("aria-label", on ? "Hide password" : "Show password");
      btn.setAttribute("aria-pressed", String(on));
    };
    btn.addEventListener("click", e => {
      e.preventDefault();
      const at = input.selectionStart;
      show(input.type === "password");
      input.focus();
      try { input.setSelectionRange(at, at); } catch (_) {}
    });
    show(false);
    wrap.appendChild(btn);
  }
  const scan = root => root.querySelectorAll?.('input[type="password"]').forEach(add);
  const start = () => {
    scan(document);
    new MutationObserver(list => list.forEach(m => m.addedNodes.forEach(n => n.nodeType === 1 && (n.matches('input[type="password"]') ? add(n) : scan(n))))).observe(document.body, { childList: true, subtree: true });
  };
  document.readyState === "loading" ? document.addEventListener("DOMContentLoaded", start) : start();
})();
