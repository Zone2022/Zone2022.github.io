(() => {
  const desk = document.getElementById("hero-art");
  if (!desk || !("IntersectionObserver" in window)) return;
  const dialogs = [...document.querySelectorAll("dialog")];
  let onScreen = false;

  function sync() {
    const { scene, transition } = document.body.dataset;
    const playing = onScreen && !document.hidden &&
      (!scene || scene === "desk") && transition !== "playing" &&
      document.documentElement.dataset.motion === "on" && !dialogs.some(dialog => dialog.open);
    desk.toggleAttribute("data-breeze-playing", playing);
  }

  new IntersectionObserver(([entry]) => {
    onScreen = entry.isIntersecting;
    sync();
  }).observe(desk);
  const dialogObserver = new MutationObserver(sync);
  for (const dialog of dialogs) dialogObserver.observe(dialog, { attributes: true, attributeFilter: ["open"] });
  for (const event of ["visibilitychange", "motionchange", "scene-transition-start", "scene-transition-end"]) {
    document.addEventListener(event, sync);
  }
  window.addEventListener("hashchange", sync);
  window.addEventListener("pageshow", sync);
})();
