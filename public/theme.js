// The theme control. The page itself carries the foundation's own script that applies the choice before the first paint. Nothing on this site needs JavaScript to work.
(() => {
  const KEY = "stack-ui.theme";
  const read = () => { try { const v = localStorage.getItem(KEY); return v === "light" || v === "dark" ? v : "system"; } catch { return "system"; } };
  const apply = (v) => { if (v === "system") document.documentElement.removeAttribute("data-stack-theme"); else document.documentElement.setAttribute("data-stack-theme", v); };
  addEventListener("DOMContentLoaded", () => {
    // On a phone the navigation scrolls sideways: show the page one is on.
    const here = document.querySelector(".accounts-nav [aria-current]");
    const strip = document.querySelector(".accounts-nav");
    if (here && strip) strip.scrollLeft = here.offsetLeft - strip.offsetLeft - 48;
    const control = document.querySelector("[data-stack-theme-control]");
    if (!control) return;
    control.value = read();
    control.addEventListener("change", () => { try { if (control.value === "system") localStorage.removeItem(KEY); else localStorage.setItem(KEY, control.value); } catch { /* not remembered */ } apply(control.value); });
  });
})();
