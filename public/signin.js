// Sign-in page: shows the Google and LinkedIn buttons that are set up, or the signed-in state.
const $ = (s) => document.querySelector(s);
const raw = new URLSearchParams(location.search).get('returnTo') || '/';
// Only same-site paths (the server checks this again).
const returnTo = /^\/(?!\/)[^\\]*$/.test(raw) && !raw.startsWith('/signin') ? raw : '/';
for (const p of ['google', 'linkedin']) $(`#btn-${p}`).href = `/auth/${p}/login?returnTo=${encodeURIComponent(returnTo)}`;
$('#skip').href = returnTo;
$('#continue').href = returnTo;

fetch('/api/me', { credentials: 'same-origin' })
  .then((r) => (r.ok ? r.json() : { signedIn: false, providers: {} }))
  .catch(() => ({ signedIn: false, providers: {} }))
  .then((me) => {
    if (me.signedIn) {
      $('#signedout').hidden = true;
      $('#signedin').hidden = false;
      $('#hello').textContent = `You're signed in${me.firstName || me.name ? ', ' + (me.firstName || me.name) : ''}`;
      return;
    }
    const prov = me.providers || {};
    $('#btn-google').hidden = !prov.google;
    $('#btn-linkedin').hidden = !prov.linkedin;
    $('#noproviders').hidden = Boolean(prov.google || prov.linkedin);
  });

$('#signout').addEventListener('click', async () => {
  await fetch('/auth/logout', { method: 'POST', credentials: 'same-origin' }).catch(() => {});
  location.reload();
});
