(function () {
  var TOS_KEY = "kanasaka-tos-accepted";
  var TOS_VERSION = "20";
  var SHOW_DELAY_MS = 400;

  var TERMS_HTML =
    '<section class="tos-section">' +
    "<h3>1. Agreement to Terms</h3>" +
    "<p>By accessing or using the KANASAKA website at kanasaka.com (the \"Site\"), creating an account, or using software or downloads made available through the Site, you agree to be bound by these Terms of Service (\"Terms\"). If you do not agree, do not use the Site or our services.</p>" +
    "</section>" +
    '<section class="tos-section">' +
    "<h3>2. Description of Service</h3>" +
    "<p>KANASAKA provides an informational website, user accounts, downloads of KANASAKA software, a free public download of KS_Link (a separate messaging service described in Section 14), downloads of KS_C (a coding agent described in Section 15), KS_D and KS_Cloud, our online service for private repositories at kanasaka.com/cloud (described in Section 16), support and contact channels, and related online services. Features and product availability may change, be limited, or be withdrawn during active development.</p>" +
    "</section>" +
    '<section class="tos-section">' +
    "<h3>3. Eligibility</h3>" +
    "<p>You must be at least 16 years old and able to form a binding contract under applicable law. By using the Site, you represent that you meet these requirements. If you use the Site on behalf of an organization, you represent that you have authority to bind that organization.</p>" +
    "</section>" +
    '<section class="tos-section">' +
    "<h3>4. Accounts and Security</h3>" +
    "<p>You are responsible for maintaining the confidentiality of your login credentials and for all activity under your account. You must provide accurate registration information, keep it up to date, and notify us promptly of unauthorized access. Your KANASAKA account ID is used to identify your account for permissions and software access. Access is tied to your account, not to a specific device. We may suspend or terminate accounts that violate these Terms or pose a security risk.</p>" +
    "</section>" +
    '<section class="tos-section">' +
    "<h3>5. Acceptable Use</h3>" +
    "<p>You agree not to:</p>" +
    "<ul>" +
    "<li>use the Site or downloads for unlawful, harmful, or fraudulent purposes;</li>" +
    "<li>attempt to gain unauthorized access to systems, accounts, restricted content, or data;</li>" +
    "<li>interfere with or disrupt the Site, its infrastructure, or other users;</li>" +
    "<li>reverse engineer, decompile, or redistribute software except as expressly permitted;</li>" +
    "<li>scrape, harvest, or automate access in a manner that burdens our services;</li>" +
    "<li>upload malware or submit false, misleading, or abusive content.</li>" +
    "</ul>" +
    "</section>" +
    '<section class="tos-section">' +
    "<h3>6. Software Access and Downloads</h3>" +
    "<p>KS_Link is free, as described in Section 14. KS_C is described in Section 15. Software is provided for personal or internal business use under these Terms unless a separate license agreement applies. Pre-release builds may be incomplete, unstable, or change without notice. You download and use software at your own risk. Distribution, sublicensing, or commercial resale of downloads or software is prohibited unless we authorize it in writing. Certain products, including private alpha releases, may be limited to designated accounts or platforms.</p>" +
    "</section>" +
    '<section class="tos-section">' +
    "<h3>7. Intellectual Property</h3>" +
    "<p>The Site, KANASAKA branding, logos, text, graphics, and software are owned by KANASAKA or its licensors and protected by intellectual property laws. These Terms do not grant you any ownership rights except the limited right to use the Site and permitted downloads or software in accordance with these Terms.</p>" +
    "</section>" +
    '<section class="tos-section">' +
    "<h3>8. Privacy</h3>" +
    "<p>Our handling of personal data is described in our Privacy Policy. By using the Site, you acknowledge that we process account, security, and usage data as needed to operate the service.</p>" +
    "</section>" +
    '<section class="tos-section">' +
    "<h3>9. Disclaimers</h3>" +
    "<p>The Site and all software are provided \"as is\" and \"as available\" without warranties of any kind, whether express or implied, including merchantability, fitness for a particular purpose, and non-infringement. We do not guarantee uninterrupted, secure, or error-free operation. Market, portfolio, and analysis features in KANASAKA software are provided for informational and tooling purposes only. They do not constitute investment, tax, or legal advice, and they are not a regulated financial service. You are solely responsible for your financial decisions. Software that relies on third-party services does not include those services; we do not operate them and are not responsible for their availability, accuracy, or policies.</p>" +
    "</section>" +
    '<section class="tos-section">' +
    "<h3>10. Limitation of Liability</h3>" +
    "<p>To the fullest extent permitted by law, KANASAKA and its operators will not be liable for indirect, incidental, special, consequential, or punitive damages, or for loss of profits, data, or goodwill arising from your use of the Site or software. Our total liability for any claim relating to the Site or services will not exceed €100.</p>" +
    "</section>" +
    '<section class="tos-section">' +
    "<h3>11. Indemnification</h3>" +
    "<p>You agree to indemnify and hold harmless KANASAKA from claims, damages, and expenses (including reasonable legal fees) arising from your misuse of the Site, violation of these Terms, or infringement of third-party rights.</p>" +
    "</section>" +
    '<section class="tos-section">' +
    "<h3>12. Termination</h3>" +
    "<p>You may stop using the Site at any time. We may suspend or terminate access if you breach these Terms or if required for legal, security, or operational reasons. Upon termination, access to downloads and software that depends on your account may end immediately. Provisions that by nature should survive termination will remain in effect.</p>" +
    "</section>" +
    '<section class="tos-section">' +
    "<h3>13. Changes to Terms</h3>" +
    "<p>We may update these Terms from time to time. Material changes will be indicated by updating the effective date and, where appropriate, the Terms version. Continued use after changes become effective constitutes acceptance of the revised Terms. If you do not agree to updated Terms, you must stop using the Site.</p>" +
    "</section>" +
    '<section class="tos-section">' +
    "<h3>14. KS_Link</h3>" +
    "<p>KS_Link is a free, alpha-stage end-to-end encrypted messaging application distributed from this Site. A KS_Link account is a KANASAKA account: you sign in to KS_Link with your KANASAKA credentials, and you can create that account and sign in either on this Site or inside the KS_Link app, and when you do it in the app your credentials are sent to this Site, not to KS_Link&rsquo;s own servers. Your password, two-factor sign-in and other account settings are managed through your Settings on this Site. Deleting your KANASAKA account also erases your KS_Link account and the data KS_Link holds for it (other than limited records we are required or permitted to keep, described in our Privacy Policy). Changing your password or turning off two-factor sign-in on this Site also ends your KS_Link sign-ins. KS_Link operates its own separate messaging infrastructure for everything beyond account identity &mdash; conversations, message delivery, and social features &mdash; which is described for your reference in our Privacy Policy. A KS_Link account created before KANASAKA sign-in was built into the app no longer has a separate password: it is matched to a KANASAKA account by the verified email address the first time you sign in with that KANASAKA account, and an old account that is not claimed within a period we announce may be deleted.</p>" +
    "<p>KS_Link is pre-release software: it may be incomplete or unstable, may contain security issues not yet discovered, and may change materially — including in ways that are not backward compatible — without notice. It is provided \"as is\" under the disclaimers in Section 9. You must be at least 16 years old to create a KS_Link account.</p>" +
    "<p>KS_Link can keep your conversation history, including images, on your own device in encrypted form, so it is still there when you reopen the app. That copy exists only on that device: it is encrypted with a key held in the device&rsquo;s secure storage, it is never uploaded to us, and it does not transfer to your other devices. You are responsible for your device and its security. We cannot read, recover or restore saved history; it is lost if you delete it, if you turn history off, if the app&rsquo;s data or the device&rsquo;s secure storage is reset, or if the device is lost. You can turn history off, choose how long messages are kept, erase it when you sign out, or delete it at any time in the app&rsquo;s Settings. Images sent in chats are automatically resized and compressed on your device to fit within message size limits.</p>" +
    "<p>KS_Link includes a user-facing reporting mechanism for content or accounts that violate the law or KS_Link's own acceptable-use terms. Reported material and limited associated records may be retained for a period after a report (at least 90 days) to support a review process and to meet legal reporting obligations that may apply to online messaging services, including reporting apparent child sexual abuse material to the relevant authorities where required by law. We may suspend or remove access to KS_Link, or to a specific account, for violations of its acceptable-use terms, for legal compliance, or for security reasons.</p>" +
    "</section>" +
    '<section class="tos-section">' +
    "<h3>15. KS_C</h3>" +
    "<p>KS_C is a desktop coding agent distributed from this Site for Windows and Linux. It is currently in beta. KS_C requires a KANASAKA account: you create it and sign in inside the KS_C app, and when you do, your credentials are sent to this Site and not to any other server. You can also sign in to KS_C or KS_C Remote with Google. The app then opens your browser on kanasaka.com, shows you a short confirmation code that you type on that page, and sends you on to Google, where you choose your Google account; the app never sees your Google credentials. If you have no KANASAKA account yet, you choose your account ID and accept these Terms and the Privacy Policy in the app (or on the page in your browser), and the account is created from what Google tells us (Section 3 of the Privacy Policy). The app proves that it is the app that began the sign-in with a secret that only it holds, and the sign-in ends if it is not finished within about half an hour. Only type the code shown in your own app: if someone sends you a link or a code to confirm a sign-in you did not start, do not continue, because completing it would give that person access to your account. Some account IDs are reserved (for example names that belong to KANASAKA itself or that would hide a KS_Cloud address) and cannot be chosen. Each device you sign in on has its own session, which you can end from the app or from your Settings on this Site. Changing or resetting your password, or turning off a two-factor method, ends those sessions, as does deleting your KANASAKA account, and a session also ends 150 days after you signed in. You must be at least 16 years old to create the account KS_C requires.</p>" +
    "<p>KS_C does not include a language model. To use it you connect a model endpoint that you provide: a model server on your own machine or network, such as Ollama or LM Studio, or a cloud provider such as Anthropic, OpenAI or Google, using your own account and API key. You are responsible for those third-party accounts, any fees they charge and their terms. We do not operate those services and are not a party to your agreement with them, and we are not responsible for their availability, output or policies. What KS_C sends to a provider you configured goes to that provider and not to us.</p>" +
    "<p>KS_C reads the files in a project folder you choose and, as you allow, edits those files, runs commands on your computer and fetches web pages. An AI model can be wrong, and it can be misled by text in the files, web pages and tool results it reads. You are responsible for reviewing what KS_C proposes before you approve it, for the commands and modes you allow, for keeping backups or version control of your work, and for the content you send to a model provider. Auto modes and ticked permissions let KS_C act without asking for each step. Auto Max does the whole job without asking, including commands that reach outside the project folder and writes to files that run outside the sandbox; it still asks before dangerous plugin actions and programs that act on the machine, and it makes mistakes you will not see before they happen. Use these modes only on projects and machines where you accept that. A command sandbox is available on Linux only; on Windows commands run with your permissions. KS_C safeguards reduce risk but cannot remove it. Output produced by a model is provided as is, may be inaccurate, insecure or infringing, and is not professional advice; you are responsible for how you use it.</p>" +
    "<p>KS_C also has a Plugins page, which lists third-party integrations as a logo and a name. The logos, names and trademarks shown there belong to their respective owners and are used solely for identification purposes. Unless explicitly stated otherwise, these integrations are not affiliated with, endorsed by, or officially maintained by the respective service providers or by KANASAKA. Installing a plugin that is an npm package downloads that one pinned version, and the packages it needs, from the npm registry into KS_C's own folder, without running their install scripts; once on, it is a program that runs on your computer with your permissions and is not sandboxed, and it is made and licensed by someone else. KS_C also shows the commits and merges of a project, and, if you connect GitHub, the pull requests of its repository, and opens links to GitHub and to plugin home pages in your browser.</p>" +
    "<p>KS_C can also make and change pictures and video in the project folder you choose. A model writes an SVG, which KS_C draws into a picture file; KS_C can combine, edit and trace pictures, and can turn animated SVG scenes into a video or GIF, and edit a video. These actions write files in your project and ask for approval like any other file change, and they never replace an existing file unless the request says so. To look at a picture or at frames of a video, KS_C shows them to the model you connected, so their contents go to that provider. Making video needs the separate ffmpeg program on your computer, which KS_C does not include and which has its own license.</p>" +
    "<p>KS_C can also open a pull request on GitHub for the branch you are on (it shows what it will create and asks first), shows a pull request's description, files and check results, searches your tasks, plugins, project files and recent commits on your computer, and can draw one frame of an animation as a preview before drawing all of it. KS_C Remote can also show which plugins your computer has installed (names only, read only), show the changes of a task's other repositories, send ready-made prompts, and, only while the app is open, tell you through the phone's notifications when a task finishes or needs an answer; it does not use a push service and a closed app is not woken.</p>" +
    "<p>To keep the cost of a model call down, KS_C may leave out of what it sends to your model provider the long middle of a very long command output, tool results from several steps earlier (replaced by a short note), pictures from earlier steps, and the definitions of optional tools until the work needs them; the full output stays in your command log on your computer, nothing is deleted from your project, and nothing extra is sent. When a conversation grows very long, KS_C asks a model to summarise its early part, which sends that part to your provider once more. KS_C Remote can also show you the plan the agent drafted and let you accept it, which starts the work on your computer, or send it back with feedback.</p>" +
    "<p>KS_C Remote is a phone app for Android, distributed from this Site as an installable file, that lets you see and control tasks you have chosen to share from KS_C on your computer, and start, follow and manage your cloud tasks and the plugins of your account just as KS_C on your computer can; those go to KS_Cloud with the phone's own session, not through the relay described below, and work whether or not your computer is on. It is also in beta, and it requires the same KANASAKA account: you sign in inside the app (with your email and password, or with Google as described above, which opens your phone&rsquo;s browser for Google&rsquo;s own screen), each phone has its own session that you can end from the app or from your Settings on this Site, and the session rules above apply to it. Remote is off on your computer every time KS_C starts and works only for tasks you switch it on for. While it is on, anyone signed in to your account can see and control those tasks, including approving the commands the agent runs, choosing Always allow (which saves a standing rule on your computer) and switching Auto Max, where the settings on your computer allow it, so you are responsible for keeping your account and your phone secure, and for what you approve from it. What the phone and your computer exchange is encrypted between your own devices and passes through a relay we operate, which cannot read it. This includes a file that KS_C put in the chat, such as a recording or a build, when you ask your phone for it: it is sent in pieces, only for a task you switched Remote on for, up to 5 GB, and never a file you approved as a secret. KS_C Remote has its own terms, which you accept in the app, and the KS_C terms in the app also apply to what happens on your computer; if they disagree about that, the KS_C terms apply. KS_C Remote is provided as is under the disclaimers in Section 9, including that a message sent from the phone may be delayed or not delivered.</p>" +
    "<p>KS_C also works with KS_Cloud (Section 16). A task in a KS_Cloud repository runs either on your computer (a Local task) or in KS_Cloud (a cloud task), and you can move it between the two; a move takes the task's history and its uncommitted work, shows what goes where before it starts, and never overwrites work at the destination. For a Local task, KS_C uses git with KS_Cloud with a token it makes for that one repository, which lasts one hour; it saves the task's uncommitted work to the repository every five minutes as a backup that only you can see, and, unless you turn it off for the task, sends the task's record with its pushes so that its commits link to the task that made them. You can also link a repository on your computer, whatever its own remote is, to a KS_Cloud repo as a git-style backup: only then does KS_C send that repository's branches you push (as ksc/ branches), the same five-minute backup of its uncommitted work, and nothing comes back unless you or your request ask for a branch to be pulled or a branch merged into another on KS_Cloud, which the agent asks you about first; removing the link stops all of it, and KS_Cloud keeps what it was sent. The plugins you turn on in KS_C, their settings and their keys belong to your KANASAKA account and apply on every computer you sign in on and in your cloud tasks; a computer receives a copy of the keys only after you confirm on it with your password or a two-factor code.</p>" +
    "<p>KS_C is pre-release software: it may be incomplete or unstable, may contain security issues not yet discovered, and may change without notice. It is provided as is under the disclaimers in Section 9.</p>" +
    "</section>" +
    '<section class="tos-section">' +
    "<h3>16. KS_D and KS_Cloud</h3>" +
    "<p>KS_D is a desktop app for Windows and Linux. KS_Cloud is our online service for private repositories, and kanasaka.com/cloud is where you use them on the web: their files and history, issues, pull requests, projects, automated runs and the checks described below. Both require a KANASAKA account. KS_D's Vault keeps encrypted databases on your own computer; they are not uploaded to us, and an agent reaches them only through the app on that computer, as far as you allow.</p>" +
    "<p><strong>Your content.</strong> The files, commits, issues, comments, pull requests, reviews and other material you put in a repository remain yours. You give us the permission we need to store, copy, process and display that material in order to provide the service to you and to the people you give access to: for example to show it, to compare and merge branches, to run the workflows you set up, and to check it as described below. You are responsible for what you store and share, including that you have the right to do so and that it does not break these Terms or the law.</p>" +
    "<p><strong>Personal repositories and organizations.</strong> Repositories you create for yourself are private: they are reachable only from your account, the git tokens you make and the agents you connect, and they are never shared with other accounts. You may create an organization and invite other KANASAKA accounts to it. Its administrators decide who may read, write, maintain or administer each of its repositories, how much runner time members may use, and whether members' agents may work in them; they are responsible for whom they let in and for removing access. Organization repositories belong to the organization. When a member leaves or is removed, their access ends, and what they contributed stays in the organization's repositories.</p>" +
    "<p><strong>Agents.</strong> You can connect AI agents to your account and let them read or change repositories. An agent writes only to branches of its own, never directly to the default branch; merging its work is a step for you or someone with the right access. You are responsible for the agents you connect, the access you give them and reviewing their changes before you merge them. You can limit, pause or remove an agent for each repository, and end its connection at any time.</p>" +
    "<p><strong>Actions.</strong> Workflows you add to a repository run your commands in isolated containers we operate, with a limited set of internet hosts they can reach and limits on running time and on how many runs may happen at once, per account and per organization. Runs may only be used to build, test and check your own software. In particular you may not use them for cryptocurrency mining, for attacking, scanning or overloading other systems, for sending unsolicited messages, or to get around these limits. Run logs and files a run leaves behind are kept for 30 days.</p>" +
    "<p><strong>Cloud tasks.</strong> A cloud task runs KS_C's agent in an isolated container we operate, on a branch of its own in your repository, with the model you choose and the model key you store for it in KS_Cloud. The limits and rules for Actions apply to it as well, and one run lasts at most six hours. Someone with write access starts it from KS_C on a computer or a phone, or from an issue, a pull request, a failed check or a comment that mentions @KS_C. Everyone who can read the repository can follow it; those with write access can send it follow-ups and resume it; the person who started it and those who maintain the repository can stop, pause, keep or delete it. Its work, including changes not yet committed, is saved so that it can carry on after a pause or a restart; what is kept and for how long is set out in the Privacy Policy. A repository's own agent setup in its .ksc1 folder (instructions, commands, output styles and rules) applies to every task on it, and its rules can only restrict what agents may do there, never allow more. Plugins you use in a cloud task reach their services with your keys through KS_Cloud, which adds the key on the way out and only to the hosts that plugin needs. You are responsible for the tasks you start and the follow-ups you send, and, as for any agent, for reviewing their changes before you merge them.</p>" +
    "<p><strong>Security and quality checks.</strong> To help you, we check what you push for text that looks like a credential, such as an API key or a private key, and record where it was found, without storing the credential itself. We also compare the package names and exact versions listed in your lockfiles with the public advisory database OSV (osv.dev, operated by Google); only those package names and versions are sent to it, never your code. These checks are aids: they do not find every problem and are no guarantee of security.</p>" +
    "<p><strong>Secrets, webhooks and SSH keys.</strong> If you administer a repository, you decide which credentials you store in it as secrets for its runs and to which internet addresses its webhooks send information about it; store only credentials you are allowed to use, and send that information only where you are allowed to. We protect stored secrets as described in the Privacy Policy, but if you think one has been exposed, replace it at its source. Webhooks may only point at systems you are entitled to receive such notifications on; you may not use them to reach or overload other systems. Keep the private part of your SSH keys to yourself: whatever is done with a key you added is done with your access, and a deploy key acts for its repository. Remove keys you no longer use or may have lost.</p>" +
    "<p><strong>Deleting.</strong> A repository you delete is kept for 14 days, during which you can restore it, and is then erased. Deleting your KANASAKA account erases your personal repositories at once, including those in the trash, together with your inbox and the git tokens you made. An organization in which you are the only member is deleted with its repositories; an organization with other members continues, and if you are its only administrator you must first make another member administrator.</p>" +
    "<p><strong>Limits and availability.</strong> Repositories have a storage limit and runs have time limits, which we may change. KS_D and KS_Cloud are pre-release: they may be incomplete or unstable, may contain security issues not yet discovered, and may change without notice. They are provided as is under the disclaimers in Section 9. Keep your own copies of anything important; you can clone a repository with git at any time.</p>" +
    "</section>" +
    '<section class="tos-section">' +
    "<h3>17. Governing Law</h3>" +
    "<p>These Terms are governed by the laws of Germany, excluding conflict-of-law rules. Mandatory consumer protections in your country of residence remain unaffected where applicable.</p>" +
    "</section>" +
    '<section class="tos-section">' +
    "<h3>18. Contact</h3>" +
    "<p>Questions about these Terms: <a href=\"mailto:contactns@kanasaka.com\">contactns@kanasaka.com</a></p>" +
    "<p class=\"tos-effective\">Effective date: 2 January 2027</p>" +
    "</section>";

  var scheduled = false;
  var visible = false;
  var COOKIE_ACK_KEY = "kanasaka-cookie-ack";

  function isAccepted() {
    try {
      return localStorage.getItem(TOS_KEY) === TOS_VERSION;
    } catch (err) {
      return false;
    }
  }

  function recordAcceptance() {
    try {
      localStorage.setItem(TOS_KEY, TOS_VERSION);
      localStorage.setItem(COOKIE_ACK_KEY, "1");
    } catch (err) {
      /* continue even if storage is blocked */
    }

    if (
      window.KanasakaAuth &&
      window.KanasakaAuth.getSession &&
      window.KanasakaAuth.getSession().authenticated
    ) {
      fetch("/api/tos/accept", {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ tosVersion: TOS_VERSION }),
      }).catch(function () {
        /* best effort */
      });
    }
  }

  // The Terms are a quiet notice at the foot of the page, never a wall: the
  // site can be read before anything is accepted. Creating an account asks
  // for its own, explicit agreement (register form), and the full text is at
  // /legal/terms/.
  function showNotice() {
    if (visible || isAccepted()) {
      return;
    }

    var banner = document.createElement("div");
    banner.className = "cookie-consent terms-notice";
    banner.setAttribute("role", "region");
    banner.setAttribute("aria-label", "Terms and cookie notice");

    var text = document.createElement("p");
    text.className = "cookie-consent-text";
    text.innerHTML =
      'By using this site you agree to the <a href="/legal/terms/">Terms of Service</a> and the <a href="/legal/privacy/">Privacy Policy</a>. ' +
      'It sets one strictly necessary session cookie and no tracking or advertising cookies (<a href="/legal/cookies/">Cookie Policy</a>).';

    var ok = document.createElement("button");
    ok.type = "button";
    ok.className = "cookie-consent-ok";
    ok.textContent = "Accept";
    ok.addEventListener("click", function () {
      recordAcceptance();
      banner.remove();
      visible = false;
    });

    banner.appendChild(text);
    banner.appendChild(ok);
    document.body.appendChild(banner);
    visible = true;
  }

  function scheduleShow() {
    if (scheduled || isAccepted()) {
      return;
    }

    scheduled = true;
    window.setTimeout(showNotice, SHOW_DELAY_MS);
  }

  function init() {
    if (isAccepted()) {
      return;
    }

    scheduleShow();
  }

  // A signed-in account that has not accepted the current Terms (they changed since it did) is asked before anything else: the
  // full text, an agreement box, Accept, or Sign out. The quiet notice above is for visitors; this one does not go away by itself.
  var required = false;
  function require() {
    if (required) return;
    required = true;
    var overlay = document.createElement("div");
    overlay.className = "tos-overlay";
    overlay.setAttribute("role", "dialog");
    overlay.setAttribute("aria-modal", "true");
    overlay.setAttribute("aria-labelledby", "tos-required-title");
    overlay.innerHTML =
      '<div class="tos-dialog">' +
      '<div class="tos-dialog-header"><h2 id="tos-required-title">Updated Terms of Service</h2>' +
      '<p>The Terms and the <a href="/legal/privacy/">Privacy Policy</a> now cover KS_D and KS_Cloud. Accept them to keep using your account.</p></div>' +
      '<div class="tos-dialog-body" tabindex="0">' + TERMS_HTML + "</div>" +
      '<div class="tos-dialog-footer">' +
      '<label class="tos-accept-label"><input type="checkbox" id="tos-required-agree"> I agree to the Terms of Service and the Privacy Policy.</label>' +
      '<p class="tos-required-error" role="alert" hidden></p>' +
      '<div class="tos-required-actions"><button type="button" class="button" id="tos-required-accept" disabled>Accept</button>' +
      '<button type="button" class="button secondary" id="tos-required-out">Sign out</button></div>' +
      "</div></div>";
    document.body.appendChild(overlay);
    document.body.classList.add("tos-open");
    ["site-header", "main-content", "site-footer"].forEach(function (id) {
      var el = document.getElementById(id);
      if (el) el.setAttribute("inert", "");
    });
    var agree = overlay.querySelector("#tos-required-agree");
    var accept = overlay.querySelector("#tos-required-accept");
    var error = overlay.querySelector(".tos-required-error");
    agree.addEventListener("change", function () {
      accept.disabled = !agree.checked;
    });
    accept.addEventListener("click", function () {
      accept.disabled = true;
      fetch("/api/tos/accept", { method: "POST", credentials: "include", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ tosVersion: TOS_VERSION }) })
        .then(function (r) {
          if (!r.ok) throw new Error("not saved");
          try {
            localStorage.setItem(TOS_KEY, TOS_VERSION);
            localStorage.setItem(COOKIE_ACK_KEY, "1");
          } catch (err) {
            /* storage blocked: the account has it */
          }
          // Pages that waited for this (Code) start over with the Terms accepted.
          location.reload();
        })
        .catch(function () {
          error.textContent = "That did not go through. Try again.";
          error.hidden = false;
          accept.disabled = !agree.checked;
        });
    });
    overlay.querySelector("#tos-required-out").addEventListener("click", function () {
      var done = function () {
        location.href = "/";
      };
      if (window.KanasakaAuth && window.KanasakaAuth.logout) window.KanasakaAuth.logout().then(done, done);
      else done();
    });
    window.requestAnimationFrame(function () {
      overlay.classList.add("is-visible");
      agree.focus();
    });
  }

  window.KanasakaTerms = {
    require: require,
    init: init,
    isAccepted: isAccepted,
    TERMS_HTML: TERMS_HTML,
    TOS_VERSION: TOS_VERSION,
  };

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
  } else {
    init();
  }
})();
