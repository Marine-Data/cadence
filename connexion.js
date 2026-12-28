// Connexion de Cadence : même compte que Vision (même base, même domaine).
// Chargé avant le script de chaque page. Il ajoute l'identité de la personne connectée
// à chaque appel des services de Cadence, et affiche l'écran de connexion s'il le faut.
(function () {
  const URL_BASE = "https://osqyczwawbbwjwaubtvc.supabase.co";
  const CLE_PUBLIQUE = "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6Im9zcXljendhd2Jid2p3YXVidHZjIiwicm9sZSI6ImFub24iLCJpYXQiOjE3ODE5Nzk1MjUsImV4cCI6MjA5NzU1NTUyNX0.Lk2iuL3v_AGuXbyG5yU_-cfvnOtmYoWxiYdyCVKxXzg";
  const SERVICES = URL_BASE + "/functions/v1/";
  const client = window.supabase.createClient(URL_BASE, CLE_PUBLIQUE);
  const fetchOrigine = window.fetch.bind(window);

  let ecran = null;
  let attente = null; // promesse partagée par tous les appels en attente de connexion
  let debloquer = null;
  let compteRefuse = null; // compte connecté mais non autorisé

  function style() {
    if (document.getElementById("cx-style")) return;
    const s = document.createElement("style");
    s.id = "cx-style";
    s.textContent = `
      #cx{position:fixed;inset:0;z-index:99999;display:flex;align-items:center;justify-content:center;padding:24px;
        background:linear-gradient(180deg,#1c1b30,#2B2A4A);color:#f4f0e6;font-family:'Nunito Sans',system-ui,sans-serif}
      #cx .cx-carte{width:100%;max-width:360px;text-align:center}
      #cx h1{font-family:'Quicksand',system-ui,sans-serif;font-size:30px;margin:0 0 8px;color:#F4C969}
      #cx p{font-size:16px;line-height:1.5;margin:0 0 18px;color:#c9c6de}
      #cx label{display:block;text-align:left;font-size:14px;margin:0 0 6px;color:#f4f0e6}
      #cx input{width:100%;box-sizing:border-box;font-size:16px;padding:14px;border-radius:14px;border:1px solid #6a6690;background:#fff;color:#12283e;margin:0 0 12px}
      #cx button{width:100%;font-size:16px;font-weight:700;min-height:48px;border:0;border-radius:14px;background:#F4C969;color:#1c1b30;cursor:pointer}
      #cx button.cx-lien{background:none;color:#f4f0e6;font-weight:400;text-decoration:underline;margin-top:8px}
      #cx button:disabled{opacity:.6}
      #cx :focus-visible{outline:3px solid #fff;outline-offset:2px}
      #cx .cx-msg{color:#ffc9b8;min-height:24px;margin:12px 0 0;font-size:15px}`;
    document.head.appendChild(s);
  }

  function afficher(message) {
    if (!document.body) {
      document.addEventListener("DOMContentLoaded", () => attente && afficher(message), { once: true });
      return;
    }
    style();
    if (!ecran) {
      ecran = document.createElement("div");
      ecran.id = "cx";
      ecran.setAttribute("role", "dialog");
      ecran.setAttribute("aria-modal", "true");
      ecran.setAttribute("aria-label", "Connexion à Cadence");
      document.body.appendChild(ecran);
      etapeEmail();
    }
    if (message) ecran.querySelector(".cx-msg").textContent = message;
  }

  function etapeEmail() {
    ecran.innerHTML = `<form class="cx-carte"><h1>Cadence</h1>
      <p>Connecte-toi avec la même adresse que sur Vision.</p>
      <label for="cx-email">Ton adresse e-mail</label>
      <input id="cx-email" type="email" autocomplete="email" required>
      <button type="submit">Recevoir mon lien</button><p class="cx-msg" role="status"></p></form>`;
    const f = ecran.querySelector("form");
    f.addEventListener("submit", async (e) => {
      e.preventDefault();
      const email = f.querySelector("input").value.trim();
      const b = f.querySelector("button");
      b.disabled = true;
      const { error } = await client.auth.signInWithOtp({
        email,
        options: { shouldCreateUser: false, emailRedirectTo: location.origin + location.pathname },
      });
      b.disabled = false;
      if (error) {
        f.querySelector(".cx-msg").textContent =
          error.status === 429 ? "Trop d'essais. Réessaie dans quelques minutes." : "L'e-mail n'est pas parti. Vérifie l'adresse et réessaie.";
      } else etapeCode(email);
    });
  }

  function etapeCode(email) {
    ecran.innerHTML = `<form class="cx-carte"><h1>Regarde tes mails</h1>
      <p>Ouvre le lien reçu, sur ce même appareil. Si l'e-mail contient un code, tu peux aussi le taper ici.</p>
      <label for="cx-code">Code reçu</label>
      <input id="cx-code" inputmode="numeric" autocomplete="one-time-code" required>
      <button type="submit">Valider le code</button>
      <button type="button" class="cx-lien">Changer d'adresse</button><p class="cx-msg" role="status"></p></form>`;
    const f = ecran.querySelector("form");
    f.querySelector(".cx-lien").addEventListener("click", etapeEmail);
    f.addEventListener("submit", async (e) => {
      e.preventDefault();
      const { error } = await client.auth.verifyOtp({ email, token: f.querySelector("input").value.trim(), type: "email" });
      if (error) f.querySelector(".cx-msg").textContent = "Code invalide ou expiré. Réessaie ou ouvre le lien de l'e-mail.";
    });
  }

  function demanderConnexion(message) {
    if (!attente) attente = new Promise((ok) => (debloquer = ok));
    afficher(message);
    return attente;
  }

  function connectee(session) {
    if (compteRefuse) {
      if (session.user.id !== compteRefuse) location.reload();
      return;
    }
    if (ecran) { ecran.remove(); ecran = null; }
    if (debloquer) { const ok = debloquer; debloquer = null; attente = null; ok(); }
  }

  client.auth.onAuthStateChange((evenement, session) => {
    if (session && evenement === "SIGNED_IN") connectee(session);
    if (evenement === "SIGNED_OUT") demanderConnexion();
  });

  async function jeton() {
    for (;;) {
      const { data } = await client.auth.getSession();
      if (data.session) return data.session.access_token;
      await demanderConnexion();
    }
  }

  window.fetch = async function (cible, options) {
    const adresse = typeof cible === "string" ? cible : cible && (cible.url || String(cible));
    if (!adresse || !adresse.startsWith(SERVICES)) return fetchOrigine(cible, options);
    const entetes = new Headers((options && options.headers) || {});
    entetes.set("Authorization", "Bearer " + (await jeton()));
    const reponse = await fetchOrigine(cible, { ...options, headers: entetes });
    if (reponse.status === 401) {
      const { data } = await client.auth.getSession();
      compteRefuse = data.session ? data.session.user.id : null;
      demanderConnexion("Ce compte n'a pas accès à Cadence. Connecte-toi avec ton adresse Vision.");
    }
    return reponse;
  };

  // Pages qui n'appellent aucun service au chargement : demander quand même la connexion.
  client.auth.getSession().then(({ data }) => { if (!data.session) demanderConnexion(); });
})();
