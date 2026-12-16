// Top navigation bar shared by the agent portal and the Admin Console (styles in nav.css).
// The page's HTML has the bar with just the logo; once someone is signed in, mount() adds the links and,
// at the right end, a round avatar with their Google profile photo (user.picture, saved when they sign in), or
// their initials when there's none or it doesn't load. The avatar opens a small account menu with their
// name, email, the Light / Dark / Auto look, and Sign out. Up to 900px wide the links sit in a menu behind
// a hamburger button, next to the avatar. Each menu closes on a link tap, a tap outside, Escape, or opening
// the other one.
// The look is saved on their account (POST /api/profile, netlify/lib/profile.mjs) and comes back with /api/me
// on every page, so it follows them to other devices and through signing out. A copy in this browser
// ("ohTheme") lets each page's <head> set it before the page paints, so it doesn't flash the other look.
window.OHNav = (function () {
  let header = null;
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

  // Light or dark on <html data-theme> (brand.css and each page's colors); "auto" leaves it to the device.
  const THEME_KEY = "ohTheme";
  const THEMES = [
    { value: "light", label: "Light", icon: '<circle cx="12" cy="12" r="4"/><path d="M12 2.5v2M12 19.5v2M4.6 4.6l1.4 1.4M18 18l1.4 1.4M2.5 12h2M19.5 12h2M4.6 19.4L6 18M18 6l1.4-1.4"/>' },
    { value: "dark", label: "Dark", icon: '<path d="M20 14.5A8 8 0 0 1 9.5 4a8 8 0 1 0 10.5 10.5z"/>' },
    { value: "auto", label: "Auto", icon: '<circle cx="12" cy="12" r="8.5"/><path d="M12 3.5v17a8.5 8.5 0 0 0 0-17z" fill="currentColor" stroke="none"/>', title: "Matches this phone or computer" },
  ];
  function applyTheme(theme) {
    const fixed = theme === "light" || theme === "dark";
    if (fixed) document.documentElement.dataset.theme = theme; else delete document.documentElement.dataset.theme;
    try { if (fixed) localStorage.setItem(THEME_KEY, theme); else localStorage.removeItem(THEME_KEY); } catch {}
  }

  // "London George" -> "LG", "Darby" -> "D", no name -> the email's first letter.
  function initials(user) {
    const name = user.name && user.name !== user.email ? user.name : "";
    const words = name.replace(/[^\p{L}\s'-]/gu, " ").split(/\s+/).filter(Boolean);
    const letters = words.length > 1 ? words[0][0] + words[words.length - 1][0] : (words[0] || user.email || "?")[0];
    return letters.toUpperCase();
  }

  // links: [{ key, href, label, count? (id of a badge the page fills in), badge? (a word beside it, e.g. "New") }];
  // current: the key of this page. A link with a badge also puts a dot on the hamburger button, which hides it.
  function mount({ links, current, user }) {
    header = document.getElementById("topnav");
    const bar = header.querySelector(".topnav-bar");
    const who = user ? esc(user.name || user.email) : "";
    // Only a Google photo address (netlify/lib/profile.mjs keeps no other kind).
    const photo = /^https:\/\/[a-z0-9.-]+\.googleusercontent\.com\//.test(user?.picture || "") ? user.picture : "";
    // The account's saved look wins over this browser's copy (someone else may have used this browser).
    const theme = THEMES.some((t) => t.value === user?.theme) ? user.theme : "auto";
    if (user && "theme" in user) applyTheme(theme);
    bar.insertAdjacentHTML("beforeend", `
      <div class="topnav-menu" id="topnavMenu"><div class="topnav-menu-inner">
        <nav class="topnav-links" aria-label="Main">${links.map((l) => `<a href="${esc(l.href)}" data-key="${esc(l.key)}"${l.key === current ? ' aria-current="page"' : ""}>${esc(l.label)}${l.count ? `<span class="topnav-count" id="${esc(l.count)}" hidden></span>` : ""}${l.badge ? `<span class="topnav-new">${esc(l.badge)}</span>` : ""}</a>`).join("")}</nav>
      </div></div>
      ${user ? `<div class="topnav-account">
        <button class="topnav-avatar${photo ? " has-photo" : ""}" type="button" aria-expanded="false" aria-controls="topnavAccount" aria-label="Account: ${who}" title="${who}"><span aria-hidden="true">${esc(initials(user))}</span>${photo ? `<img src="${esc(photo)}" alt="" referrerpolicy="no-referrer" decoding="async">` : ""}</button>
        <div class="topnav-popover" id="topnavAccount" hidden>
          <p class="topnav-who"><strong>${who}</strong>${user.name && user.name !== user.email ? `<span>${esc(user.email)}</span>` : ""}</p>
          <fieldset class="topnav-theme">
            <legend>Appearance</legend>
            <div class="topnav-seg">${THEMES.map((t) => `<label${t.title ? ` title="${t.title}"` : ""}><input type="radio" name="ohTheme" value="${t.value}"${t.value === theme ? " checked" : ""}><span><svg viewBox="0 0 24 24" aria-hidden="true">${t.icon}</svg>${t.label}</span></label>`).join("")}</div>
            <p class="topnav-theme-note" role="status"></p>
          </fieldset>
          <button type="button" class="topnav-signout">Sign out</button>
        </div>
      </div>` : ""}
      <button class="topnav-toggle" type="button" aria-expanded="false" aria-controls="topnavMenu" aria-label="Open menu"><span></span><span></span><span></span></button>`);

    header.classList.toggle("has-new", links.some((l) => l.badge));
    const toggle = bar.querySelector(".topnav-toggle"), menu = bar.querySelector(".topnav-menu");
    const avatar = bar.querySelector(".topnav-avatar"), account = bar.querySelector(".topnav-account"), popover = bar.querySelector(".topnav-popover");
    // The initials wait behind the photo while it loads, and come back if it can't (removed from Google, offline).
    const img = avatar?.querySelector("img");
    if (img) img.addEventListener("error", () => { img.remove(); avatar.classList.remove("has-photo"); });

    const menuOpen = () => header.classList.contains("open");
    const setMenu = (open) => {
      header.classList.toggle("open", open);
      toggle.setAttribute("aria-expanded", String(open));
      toggle.setAttribute("aria-label", open ? "Close menu" : "Open menu");
      if (open) setAccount(false);
    };
    const accountOpen = () => !!popover && !popover.hidden;
    function setAccount(open) {
      if (!popover) return;
      popover.hidden = !open;
      avatar.setAttribute("aria-expanded", String(open));
      if (open) setMenu(false);
    }

    toggle.onclick = () => setMenu(!menuOpen());
    menu.addEventListener("click", (e) => { if (e.target.closest("a")) setMenu(false); });
    if (avatar) avatar.onclick = () => setAccount(!accountOpen());
    document.addEventListener("keydown", (e) => {
      if (e.key !== "Escape") return;
      if (accountOpen()) { setAccount(false); avatar.focus(); }
      else if (menuOpen()) { setMenu(false); toggle.focus(); }
    });
    document.addEventListener("click", (e) => {
      if (menuOpen() && !header.contains(e.target)) setMenu(false);
      if (accountOpen() && !account.contains(e.target)) setAccount(false);
    });
    matchMedia("(min-width: 901px)").addEventListener("change", (e) => { if (e.matches) setMenu(false); });

    // A new look shows at once; saving it to the account runs in order, so the last pick is the one kept.
    let saving = Promise.resolve();
    bar.querySelectorAll('.topnav-seg input').forEach((input) => input.addEventListener("change", () => {
      const pick = input.value, note = bar.querySelector(".topnav-theme-note");
      applyTheme(pick);
      saving = saving.then(async () => {
        const r = await fetch("/api/profile", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ theme: pick }) }).catch(() => null);
        note.textContent = r?.ok ? "" : "Couldn't save it to your account, so the next page won't keep it. Try again.";
      });
    }));

    const out = bar.querySelector(".topnav-signout");
    if (out) out.onclick = async () => {
      out.disabled = true; out.textContent = "Signing out…";
      await fetch("/api/auth/logout", { method: "POST" }).catch(() => {});
      location.reload();
    };
  }

  // For pages that switch views without reloading (the Admin Console's sections).
  function setCurrent(key) {
    header?.querySelectorAll(".topnav-links a").forEach((a) => {
      if (a.dataset.key === key) a.setAttribute("aria-current", "page"); else a.removeAttribute("aria-current");
    });
  }

  return { mount, setCurrent };
})();
