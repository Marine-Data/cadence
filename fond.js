// Fond d'écran de Cadence : la lune du jour (vraie forme) et un paysage pour l'élément du jour.
// Décor seulement : il passe derrière le contenu, et une courte légende dit ce qu'on voit.
(function () {
  const NOMS_LUNE = { nouvelle: "Nouvelle lune", croissante: "Lune croissante", pleine: "Pleine lune", decroissante: "Lune décroissante" };
  const ELEMENTS = {
    bois:  { nom: "Bois",  nuit: ["#17302a", "#2f6a4a"], jour: ["#e3efdf", "#8dbb8f"] },
    feu:   { nom: "Feu",   nuit: ["#35192a", "#a8432f"], jour: ["#fbe6d8", "#ea9a78"] },
    terre: { nom: "Terre", nuit: ["#2e2430", "#8a6430"], jour: ["#f5ead2", "#d6ac68"] },
    metal: { nom: "Métal", nuit: ["#222a3a", "#69748a"], jour: ["#e9edf2", "#a9b4c4"] },
    eau:   { nom: "Eau",   nuit: ["#152445", "#2c6296"], jour: ["#dcebf6", "#7fb1d8"] },
  };
  // Un paysage par élément, deux plans superposés (viewBox 390 × 200).
  const PAYSAGES = {
    eau: ["M0 90q33-26 65 0t65 0 65 0 65 0 65 0 65 0V200H0Z", "M0 135q24-20 49 0t49 0 49 0 49 0 49 0 49 0 49 0 49 0V200H0Z"],
    feu: ["M0 200V130Q25 120 30 70q28 30 32 62 26-30 22-84 44 40 50 88 20-16 20-52 34 28 40 60 26-34 20-86 48 42 54 90 18-18 18-46 34 24 40 58 20-10 26-40 24 22 38 50V200Z", "M0 200V165q28-8 34-36 26 18 34 38 24-14 24-46 36 22 44 50 22-12 26-38 30 18 38 42 24-16 24-46 38 24 46 50 20-10 24-34 28 16 36 36 26-10 34-28 18 12 26 24V200Z"],
    terre: ["M0 110Q90 40 190 100T390 80V200H0Z", "M0 150Q110 95 220 145T390 130V200H0Z"],
    metal: ["M0 140 60 60 95 105 150 25 215 120 260 70 320 130 390 50V200H0Z", "M0 170 50 120 110 165 175 100 240 165 300 125 350 160 390 130V200H0Z"],
    bois: ["M0 200V120l18-46 18 46h6l22-62 22 62h8l18-40 18 40h10l24-74 24 74h8l18-48 18 48h8l22-66 22 66h10l18-42 18 42h8l24-60 18 45H390V200Z", "M0 200V160l14-34 14 34h10l18-46 18 46h14l14-30 14 30h12l20-52 20 52h12l16-36 16 36h12l18-48 18 48h14l14-32 14 32h12l20-46 20 46h12l16-34 8 17H390V200Z"],
  };

  // Âge de la lune en jours, à midi, depuis une nouvelle lune de référence (6 janvier 2000).
  const MOIS_LUNAIRE = 29.530588853;
  function ageLune(iso) {
    const jours = (Date.parse(iso + "T12:00:00Z") - Date.UTC(2000, 0, 6, 18, 14)) / 86400000;
    return ((jours % MOIS_LUNAIRE) + MOIS_LUNAIRE) % MOIS_LUNAIRE;
  }
  // Mêmes bornes que le calendrier.
  function phaseLune(age) {
    const j = Math.floor(age) + 1;
    return j === 1 ? "nouvelle" : j <= 13 ? "croissante" : j <= 16 ? "pleine" : "decroissante";
  }
  function dessinLune(age) {
    const p = age / MOIS_LUNAIRE, q = p <= 0.5 ? p : 1 - p, r = 46;
    const rx = Math.abs(Math.cos(2 * Math.PI * q)) * r;
    const eclaire = `M0 ${-r}A${r} ${r} 0 0 1 0 ${r}A${rx.toFixed(2)} ${r} 0 0 ${q < 0.25 ? 0 : 1} 0 ${-r}Z`;
    return `<svg viewBox="-50 -50 100 100"><defs><clipPath id="fd-c"><path d="${eclaire}"/></clipPath></defs>
      <circle r="${r}" class="fd-ombre"/><g ${p > 0.5 ? 'transform="scale(-1 1)"' : ""}><path d="${eclaire}" class="fd-clair"/>
      <g clip-path="url(#fd-c)" class="fd-mers"><circle cx="14" cy="-16" r="11"/><circle cx="26" cy="9" r="7"/><circle cx="-8" cy="14" r="13"/><circle cx="-22" cy="-13" r="8"/><circle cx="10" cy="31" r="6"/></g></g></svg>`;
  }

  const s = document.createElement("style");
  s.textContent = `
    #fond{position:absolute;inset:0;overflow:hidden;pointer-events:none;background:linear-gradient(180deg,var(--fd-n1) 0%,#1c1b30 48%,var(--fd-n1) 100%);transition:background .6s ease}
    .phone.day #fond{background:linear-gradient(180deg,var(--fd-j1) 0%,#f4f1e9 55%,var(--fd-j1) 100%)}
    #fond .fd-lune{position:absolute;top:58px;right:22px;width:112px;height:112px;filter:drop-shadow(0 0 22px rgba(253,243,216,.35))}
    #fond .fd-lune svg{width:100%;height:100%;display:block}
    #fond .fd-ombre{fill:rgba(255,255,255,.09)} #fond .fd-clair{fill:#fdf3d8} #fond .fd-mers{fill:#d9c9a0;opacity:.5}
    .phone.day #fond .fd-lune{filter:none} .phone.day #fond .fd-ombre{fill:rgba(18,40,62,.12)} .phone.day #fond .fd-clair{fill:#fffdf5;stroke:rgba(18,40,62,.28);stroke-width:1}
    #fond .fd-sol{position:absolute;left:0;bottom:62px;width:100%;height:200px;fill:var(--fd-n2)}
    .phone.day #fond .fd-sol{fill:var(--fd-j2)}
    #fond .fd-sol path:first-child{opacity:.4} #fond .fd-sol path:last-child{opacity:.75}
    .fond-ciel{height:142px;margin-top:-16px;display:flex;align-items:center}
    .fond-legende{font-family:'Nunito Sans',sans-serif;font-size:15px;font-weight:700;line-height:1.5;margin:0;max-width:calc(100% - 140px)}`;
  document.head.appendChild(s);

  // iso : jour montré ; element : bois, feu, terre, metal ou eau ; phase : facultative (sinon calculée).
  window.majFond = function (iso, element, phase) {
    const phone = document.getElementById("phone");
    let fond = document.getElementById("fond");
    if (!fond) {
      fond = document.createElement("div");
      fond.id = "fond";
      fond.setAttribute("aria-hidden", "true");
      phone.prepend(fond);
    }
    const age = ageLune(iso), e = ELEMENTS[element];
    const c = e || { nuit: ["#1c1b30", "#2B2A4A"], jour: ["#f4f1e9", "#dcd8cc"] };
    fond.style.setProperty("--fd-n1", c.nuit[0]); fond.style.setProperty("--fd-n2", c.nuit[1]);
    fond.style.setProperty("--fd-j1", c.jour[0]); fond.style.setProperty("--fd-j2", c.jour[1]);
    fond.innerHTML = `<div class="fd-lune">${dessinLune(age)}</div>` +
      (e ? `<svg class="fd-sol" viewBox="0 0 390 200" preserveAspectRatio="none">${PAYSAGES[element].map((d) => `<path d="${d}"/>`).join("")}</svg>` : "");
    const legende = document.getElementById("fond-legende");
    if (legende) legende.innerText = NOMS_LUNE[phase || phaseLune(age)] + (e ? `\nÉlément ${e.nom}` : "");
  };
})();
