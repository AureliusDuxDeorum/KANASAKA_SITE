(function () {
  // Navigation/footer data and their markup live in assets/js/shell.js and are
  // pre-rendered into every page (scripts/prerender.mjs). This file hydrates
  // that markup; if a page was not pre-rendered it renders the shell itself.
  const currentPath = normalizePath(window.location.pathname);

  function normalizePath(path) {
    if (!path || path === "/") return "/";
    return path.endsWith("/") ? path : path + "/";
  }

  // The theme follows the device (prefers-color-scheme) until the visitor picks one; "system" in the
  // picker removes the choice again. motion-boot.js does the same before first paint.
  const deviceScheme = window.matchMedia("(prefers-color-scheme: light)");

  function storedTheme() {
    try {
      const stored = localStorage.getItem("kanasaka-theme");
      return stored === "light" || stored === "dark" || stored === "accent" ? stored : "";
    } catch (e) {
      return "";
    }
  }

  function resolveTheme() {
    return storedTheme() || (deviceScheme.matches ? "light" : "dark");
  }

  function initTheme() {
    applyTheme(resolveTheme(), true);
    const onChange = function () {
      if (!storedTheme()) applyTheme(resolveTheme(), true);
    };
    if (deviceScheme.addEventListener) deviceScheme.addEventListener("change", onChange);
  }

  function applyTheme(theme, keepChoice) {
    document.documentElement.setAttribute("data-theme", theme);
    // On the white theme the footer is the inside of the site: black with white text, so the page is a mix of the two, not all one.
    document.querySelectorAll(".site-footer").forEach(function (footer) {
      if (theme === "light") footer.setAttribute("data-theme", "dark");
      else footer.removeAttribute("data-theme");
    });
    if (!keepChoice) {
      try {
        localStorage.setItem("kanasaka-theme", theme);
      } catch (e) {
        // storage blocked: the theme still applies for this page
      }
    }
    syncThemePicker();
  }

  function syncThemePicker() {
    const choice = storedTheme() || "system";
    document.querySelectorAll("[data-theme-option]").forEach(function (button) {
      const selected = button.getAttribute("data-theme-option") === choice;
      button.classList.toggle("is-selected", selected);
      button.setAttribute("aria-pressed", selected ? "true" : "false");
    });
  }

  function getTheme() {
    return document.documentElement.getAttribute("data-theme") || "dark";
  }

  function setTheme(theme) {
    if (theme === "system") {
      try {
        localStorage.removeItem("kanasaka-theme");
      } catch (e) {
        // ignore
      }
      theme = resolveTheme();
      if (window.KanasakaMotion && getTheme() !== theme) {
        window.KanasakaMotion.transition(function () {
          applyTheme(theme, true);
        });
        return;
      }
      applyTheme(theme, true);
      return;
    }
    if (theme !== "dark" && theme !== "light" && theme !== "accent") {
      return;
    }
    if (window.KanasakaMotion && getTheme() !== theme) {
      window.KanasakaMotion.transition(function () {
        applyTheme(theme);
      });
      return;
    }
    applyTheme(theme);
  }

  function buildAuthControls(className) {
    const wrap = document.createElement("div");
    wrap.className = className || "header-auth";

    const session =
      window.KanasakaAuth && window.KanasakaAuth.getSession
        ? window.KanasakaAuth.getSession()
        : { authenticated: false };

    if (session.authenticated) {
      const profileLink = document.createElement("a");
      profileLink.className = "header-user";
      profileLink.href = "/account/settings/";
      profileLink.title = "Account settings";

      const avatar = document.createElement("span");
      avatar.className = "header-avatar";
      if (session.hasAvatar && session.avatarUrl) {
        const img = document.createElement("img");
        img.src = session.avatarUrl;
        img.alt = "";
        avatar.appendChild(img);
      } else {
        avatar.textContent = session.initials || "KS";
      }

      const name = document.createElement("span");
      name.className = "header-display-name";
      name.textContent = session.displayLabel || session.email;

      profileLink.appendChild(avatar);
      profileLink.appendChild(name);

      wrap.appendChild(profileLink);
      return wrap;
    }

    function openModalOnClick(link, mode) {
      link.addEventListener("click", function (event) {
        if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) {
          return;
        }
        if (window.KanasakaAuth && window.KanasakaAuth.openAuthModal) {
          event.preventDefault();
          window.KanasakaAuth.openAuthModal(mode);
        }
      });
    }

    const login = document.createElement("a");
    login.className = "auth-link";
    login.href = "/login/";
    login.textContent = "Log In";
    openModalOnClick(login, "login");

    const register = document.createElement("a");
    register.className = "auth-link secondary";
    register.href = "/register/";
    register.textContent = "Register";
    openModalOnClick(register, "register");

    wrap.appendChild(login);
    wrap.appendChild(register);
    return wrap;
  }

  // Wires up the header that is already in the page (from scripts/prerender.mjs
  // or from renderShell below). Nothing here rebuilds markup.
  function hydrateHeader(header) {
    if (!header || header.getAttribute("data-hydrated") === "1") return;
    header.setAttribute("data-hydrated", "1");

    const nav = header.querySelector(".site-nav");
    const toggle = header.querySelector(".nav-toggle");
    const terminalLink = header.querySelector(".terminal-link");

    if (terminalLink) {
      terminalLink.addEventListener("click", function () {
        if (window.KanasakaConsole) window.KanasakaConsole.open();
      });
    }

    if (toggle && nav) {
      document.addEventListener("keydown", function (event) {
        if (event.key === "Escape" && nav.classList.contains("open")) toggle.click();
      });
      toggle.addEventListener("click", function () {
        const open = nav.classList.toggle("open");
        toggle.classList.toggle("is-open", open);
        toggle.setAttribute("aria-label", open ? "Close navigation menu" : "Open navigation menu");
        toggle.setAttribute("aria-expanded", open ? "true" : "false");
        if (open) header.classList.remove("is-hidden");
      });
    }

    // The menu is a full-screen overlay at every width: a section label is a link and its pages are listed under it.

    initHeaderAutoHide(header, nav);
  }

  // Phones: the pinned header slides away while you scroll down and returns as
  // soon as you scroll up (or reach the top, open the menu, or tab into it).
  // CSS only moves it on narrow screens (.is-hidden in style.css).
  function initHeaderAutoHide(header, nav) {
    let lastY = window.scrollY;
    let ticking = false;
    const THRESHOLD = 8;
    const AFTER = 80;

    function show() {
      header.classList.remove("is-hidden");
    }

    function update() {
      ticking = false;
      const y = Math.max(0, window.scrollY);
      const dy = y - lastY;
      if (nav && nav.classList.contains("open")) {
        show();
      } else if (y <= AFTER || dy < -THRESHOLD) {
        show();
      } else if (dy > THRESHOLD) {
        header.classList.add("is-hidden");
      }
      if (Math.abs(dy) > THRESHOLD || y <= AFTER) lastY = y;
    }

    window.addEventListener(
      "scroll",
      function () {
        if (!ticking) {
          ticking = true;
          window.requestAnimationFrame(update);
        }
      },
      { passive: true }
    );
    header.addEventListener("focusin", show);
  }

  // Fallback for a page that has no pre-rendered shell: render it from shell.js.
  function renderShell(slot, html) {
    if (!slot || !window.KanasakaShell) return null;
    const template = document.createElement("template");
    template.innerHTML = html;
    const node = template.content.firstElementChild;
    slot.replaceWith(node);
    return node;
  }

  // The sign-in state is known (or changed): swap only the sign-in controls and
  // reveal them. The rest of the header, including an open menu and the nav
  // indicator, stays as it is. 
  function refreshHeader() {
    const header = document.getElementById("site-header");
    if (!header) return;
    const current = header.querySelector(".header-auth");
    if (current) current.replaceWith(buildAuthControls());
    // the same controls live inside the menu on the collapsed layout
    const inMenu = header.querySelector(".nav-account");
    if (inMenu) inMenu.replaceWith(buildAuthControls("nav-account"));
    header.classList.remove("is-auth-pending");
  }

  function mountLayout(authPending) {
    let header = document.getElementById("site-header");
    let footer = document.getElementById("site-footer");

    if (header && !header.classList.contains("site-header") && window.KanasakaShell) {
      header = renderShell(header, window.KanasakaShell.renderHeader({ path: currentPath, authPending: authPending === true }));
    }
    hydrateHeader(header);

    if (footer && !footer.classList.contains("site-footer") && window.KanasakaShell) {
      renderShell(footer, window.KanasakaShell.renderFooter());
    }

  }

  window.KanasakaLayout = {
    remount: refreshHeader,
  };

  window.KanasakaTheme = {
    getTheme: getTheme,
    setTheme: setTheme,
    syncThemePicker: syncThemePicker,
  };

  function loadScript(src) {
    return new Promise(function (resolve) {
      var script = document.createElement("script");
      script.src = src;
      script.onload = resolve;
      script.onerror = resolve;
      document.head.appendChild(script);
    });
  }

  function loadMotion() {
    return new Promise(function (resolve) {
      if (window.KanasakaMotion) {
        resolve();
        return;
      }

      loadScript("/assets/js/motion.js?v=74b409ff").then(resolve);
    });
  }

  function loadConsole() {
    if (window.KanasakaConsole || window.__ksConsoleLoading) return;
    window.__ksConsoleLoading = true;
    loadScript("/assets/js/console.js?v=1a285f2f");
  }

  function loadLogoAnimation() {
    return new Promise(function (resolve) {
      if (window.KanasakaLogoAnimation) {
        resolve();
        return;
      }

      loadScript("/assets/js/logo-animation.js?v=534a5642").then(resolve);
    });
  }

  function loadTerms() {
    return new Promise(function (resolve) {
      if (window.KanasakaTerms) {
        resolve();
        return;
      }

      loadScript("/assets/js/tos.js?v=c26aabe3").then(resolve);
    });
  }

  function loadHeroWire() {
    return new Promise(function (resolve) {
      if (!document.getElementById("hero-wire")) {
        resolve();
        return;
      }

      // the home hero is a film now: the wireframe canvas (and its scripts) load only on a page that still has one
      if (window.KanasakaHeroWire || !document.getElementById("hw-canvas")) {
        resolve();
        return;
      }

      loadScript("/assets/js/wire-font-outlines.js?v=e1daf27e")
        .then(function () {
          return loadScript("/assets/js/wire-font.js?v=e68f9123");
        })
        .then(function () {
          return loadScript("/assets/js/hero-wire.js?v=46cb912c");
        })
        .then(resolve);
    });
  }

  const COOKIE_ACK_KEY = "kanasaka-cookie-ack";

  function initCookieConsent() {
    if (localStorage.getItem(COOKIE_ACK_KEY) === "1") return;
    // Until the Terms are accepted, one notice (tos.js) covers both.
    if (localStorage.getItem("kanasaka-tos-accepted") === null) return;

    const banner = document.createElement("div");
    banner.className = "cookie-consent";
    banner.setAttribute("role", "dialog");
    banner.setAttribute("aria-label", "Cookie notice");

    const text = document.createElement("p");
    text.className = "cookie-consent-text";
    text.innerHTML =
      'We use a strictly necessary session cookie to keep you signed in — no tracking or advertising cookies. ' +
      '<a href="/legal/cookies/">Cookie Policy</a>';

    const ok = document.createElement("button");
    ok.type = "button";
    ok.className = "cookie-consent-ok";
    ok.textContent = "OK";
    ok.addEventListener("click", function () {
      localStorage.setItem(COOKIE_ACK_KEY, "1");
      banner.remove();
    });

    banner.appendChild(text);
    banner.appendChild(ok);
    document.body.appendChild(banner);
  }

  async function boot() {
    initTheme();
    initCookieConsent();

    // Scripts that do not depend on the session start loading straight away.
    const motionReady = loadMotion();

    // The shell data normally arrives with its own <script> tag; this is the
    // fallback for a page that lacks it.
    if (!window.KanasakaShell) await loadScript("/assets/js/shell.js?v=737717ba");

    // Header and footer first: the session check is a network call, and the
    // page used to sit without its header until it came back. The sign-in
    // controls stay hidden until the session is known, then the header is
    // rebuilt once with the real state.
    mountLayout(true);
    loadConsole();

    if (window.KanasakaAuth) {
      await window.KanasakaAuth.initSession();
      // The Terms changed since this account accepted them: it accepts again (or signs out) before anything else.
      const s = window.KanasakaAuth.getSession();
      if (s.authenticated && s.termsAccepted === false && !/^\/legal\//.test(location.pathname)) {
        loadTerms().then(function () {
          if (window.KanasakaTerms && window.KanasakaTerms.require) window.KanasakaTerms.require();
        });
      }
    }

    refreshHeader();
    await motionReady;

    window.requestAnimationFrame(function () {
      document.body.classList.add("is-site-ready");
      if (window.KanasakaMotion) window.KanasakaMotion.mount();
    });

    if (window.KanasakaAuth) {
      window.KanasakaAuth.initAuthForms();
      window.KanasakaAuth.initProtectedPages();
      window.KanasakaAuth.initSettingsPage();
      if (window.KanasakaAuth.applyAccountGatedVisibility) {
        window.KanasakaAuth.applyAccountGatedVisibility(document);
      }
      if (window.KanasakaAuth.initLegalNotices) {
        window.KanasakaAuth.initLegalNotices();
      }
      if (window.KanasakaAuth.initTwoFactorReminder) {
        window.KanasakaAuth.initTwoFactorReminder();
      }
    }

    await loadLogoAnimation();
    if (window.KanasakaLogoAnimation) {
      window.KanasakaLogoAnimation.init();
    }

    await loadHeroWire();
    if (window.KanasakaHeroWire) {
      window.KanasakaHeroWire.init();
    }

    await loadTerms();
    if (window.KanasakaTerms) {
      window.KanasakaTerms.init();
    }
  }

  document.addEventListener("DOMContentLoaded", boot);
})();
