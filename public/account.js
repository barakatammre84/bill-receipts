// Small "Sign in" / "Sign out" link in the page header. "Sign in" opens /signin (Google or LinkedIn).
// Signing in is optional: everything on the site works without it.
// Sign-in is tester-only for now (Cloudflare Access locks /signin and /auth/*), so the
// public header shows no "Sign in" link; testers past the Access gate still see it.
// Set to true when sign-in opens to everyone.
const SIGNIN_OPEN = false;
const slot = document.getElementById('account');
if (slot) {
  const here = location.pathname + location.search;
  const signInLink = () => {
    const a = document.createElement('a');
    a.className = 'link account-link';
    a.href = '/signin?returnTo=' + encodeURIComponent(here);
    a.textContent = 'Sign in';
    return a;
  };
  fetch('/api/me', { credentials: 'same-origin' })
    .then((r) => (r.ok ? r.json() : { signedIn: false }))
    .then((me) => {
      slot.replaceChildren();
      const canSignIn = SIGNIN_OPEN || me.tester === true;
      if (!me.signedIn) {
        if (canSignIn) slot.append(signInLink());
        return;
      }
      const hi = document.createElement('span');
      hi.className = 'account-name';
      hi.textContent = 'Hi, ' + (me.firstName || me.name || 'there');
      const out = document.createElement('button');
      out.type = 'button';
      out.className = 'link account-link';
      out.textContent = 'Sign out';
      out.addEventListener('click', async () => {
        await fetch('/auth/logout', { method: 'POST', credentials: 'same-origin' }).catch(() => {});
        slot.replaceChildren(...(canSignIn ? [signInLink()] : []));
      });
      slot.append(hi, out);
    })
    .catch(() => slot.replaceChildren(...(SIGNIN_OPEN ? [signInLink()] : [])));
}
