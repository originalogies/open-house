// The Open House Finder's one-time announcement: a popup with a short looping demo of a search (drawn in
// finder-news.css), "Try it" and "Not now". auth.js loads this file and its styles only for an agent who hasn't
// seen it, on whichever agent page they open first, and passes `seen`, which records it on their account so it
// never opens again on any phone or computer. Closing it any way counts: either button, Escape or a tap outside.
window.OHFinderNews = (function () {
  const card = (cls, time, addr, line) => `<div class="fn-card ${cls}"><span class="fn-box">✓</span><span class="fn-ph"></span><span class="fn-tx"><b>${time}</b><span>${addr}</span><i>${line}</i></span></div>`;
  // Made-up homes: the demo shows how a search goes, not what's open this week.
  const DEMO = `<div class="fn-stage" aria-hidden="true"><div class="fn-all">
    <span class="fn-label">Cities</span>
    <div class="fn-chips"><span class="fn-chip">Colleyville</span><span class="fn-chip on">Southlake</span><span class="fn-chip">Westlake</span></div>
    ${card("c1 pick p1", "12–2 PM", "12 Oak Hollow Ct", "Southlake · 4 bd · 3 ba")}
    ${card("c2", "1–3 PM", "408 Lakeside Dr", "Southlake · 5 bd · 4 ba")}
    ${card("c3 pick p3", "2–4 PM", "77 Meadow Glen", "Southlake · 3 bd · 2 ba")}
    <div class="fn-map">
      <svg viewBox="0 0 100 100" preserveAspectRatio="none"><path class="fn-road" d="M-5 38 C30 30 60 52 105 44"/><path class="fn-road" d="M48 -5 C40 35 62 60 54 105"/><path class="fn-route" pathLength="1" d="M27 22 C52 26 30 48 44 58 S58 80 68 80"/></svg>
      <span class="fn-pin p1" style="left:27%;top:22%">1</span><span class="fn-pin" style="left:74%;top:36%">1</span><span class="fn-pin p3" style="left:68%;top:80%">1</span>
    </div>
    <div class="fn-tray"><span>2 picked</span><div><span class="fn-btn route">Tour route</span><span class="fn-btn go">Share with client</span></div></div>
    <span class="fn-tap"></span>
  </div></div>`;

  // show(seen): the announcement. show(null, { how: true }): the same demo as "How it works", opened from the info
  // button on the Finder itself, with one button and nothing recorded.
  function show(seen, { how = false } = {}) {
    if (document.getElementById("finderNews") || document.querySelector("dialog[open]")) return; // something else is up; next page
    const d = document.createElement("dialog");
    d.className = "ohd fn"; d.id = "finderNews";
    d.setAttribute("aria-labelledby", "fnTitle"); d.setAttribute("aria-describedby", "fnBody");
    d.innerHTML = `<form method="dialog">${DEMO}
      ${how ? "" : '<p class="fn-kicker">New</p>'}
      <h2 class="ohd-title" id="fnTitle">${how ? "How the Open House Finder works" : "Open House Finder"}</h2>
      <p class="ohd-body" id="fnBody">${how ? "Pick your cities and dates to see every open house on the MLS. Check the ones your buyer wants to see, then tap Tour route for the drive or Share with client for a list to text them."
        : "Search every open house on the MLS by city and neighborhood. Check the ones your buyer wants to see, then get a driving route or a list to text them."}</p>
      <div class="ohd-actions">${how ? '<button class="ohd-btn" value="ok" autofocus>Got it</button>'
        : '<button class="ohd-btn ohd-ghost" value="later">Not now</button><button class="ohd-btn" value="go" autofocus>Try it</button>'}</div>
    </form>`;
    d.addEventListener("click", (e) => { if (e.target === d) d.close(); }); // the backdrop
    d.addEventListener("close", async () => {
      const go = d.returnValue === "go";
      d.remove();
      await seen?.();
      if (go) location.assign("/open-house-finder/");
    }, { once: true });
    document.body.append(d);
    d.showModal();
  }
  return { show };
})();
