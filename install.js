/* Install App, shared by all three designs. The button shows only when the browser offers an install. */
'use strict';
(() => {
  const btn = document.getElementById('installApp');
  let installEvt = null;
  const show = (v) => { btn.hidden = !v; };
  addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); installEvt = e; show(true); });
  btn.addEventListener('click', async () => {
    if (!installEvt) return;
    installEvt.prompt(); await installEvt.userChoice.catch(() => {}); installEvt = null; show(false);
  });
  addEventListener('appinstalled', () => { installEvt = null; show(false); });
})();
