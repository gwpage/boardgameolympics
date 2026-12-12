/**
 * app.js: main entry point. index.html loads it as an ES module.
 *
 * WHAT IT DOES
 *   1. boot() starts the theme (ISSUE-006), then the Supabase client
 *      (ISSUE-007). If the client can't start (bad config.js, or the Supabase
 *      library didn't load), the reason is shown in #app instead.
 *   2. startApp() (ISSUE-009, ADR-023) works out who the visitor is, then
 *      shows the right view for the hash route, and keeps it right as the
 *      route or the sign-in changes:
 *        - loading:      "Loading…" until the session is known, so a
 *                        signed-in member never sees the landing page flash up;
 *        - landing:      logged out, on every route (landing.js, ISSUE-010),
 *                        with the login options (auth.js, ISSUE-011);
 *        - registration: invited, signed in, form not filled in yet
 *                        (registration.js, ISSUE-012);
 *        - not invited:  signed in, but not a member (or deactivated), with
 *                        a Log out button;
 *        - unavailable:  Supabase couldn't be reached, with Try again;
 *        - blocked:      signed in, but the sign-in token never reached the
 *                        database, with Try again (BLOCKED TOKEN, below);
 *        - member pages: home (#/), rules, profile and admin, inside one
 *                        layout with the sidebar (ISSUE-013).
 *      The header (static in index.html, outside #app) gets the nav links for
 *      members and the Log out button for anyone signed in. Log out calls
 *      auth.js's logOut(), then reads the session again.
 *
 * ORDER MATTERS ON A SIGN-IN RETURN
 *   A magic link or OAuth sign-in comes back with the session in the URL
 *   fragment (#access_token=…). supabase-js reads it while it starts up,
 *   saves the session, and clears the fragment. So startApp() doesn't read or
 *   change the URL until `await client.auth.getSession()` has returned, which
 *   waits for that. A failed sign-in (#error=…) is left in the URL by
 *   supabase-js; startApp() keeps the error (callbackError) and removes the
 *   fragment. Neither is ever treated as a route. The error goes to the next
 *   view drawn, once: the landing page explains it (auth.js). After that it's
 *   old news, so redrawing on a hashchange doesn't bring it back.
 *
 * WHO IS A MEMBER (ISSUE-012, ADR-031)
 *   After every sign-in, loadMembership() calls the database's
 *   claim_membership(invite_token). It finds the profile linked to this
 *   sign-in, links a profile made earlier for the same address (seed data,
 *   or the admin), or makes a new one from an invitation: an email
 *   invitation to that address, or the invite link's token. Its answer is the
 *   account state: member, needs registration (a new profile whose owner
 *   hasn't sent the form yet), not invited, or deactivated.
 *
 * BLOCKED TOKEN (ISSUE-033, ADR-026)
 *   Some ad blockers (AdGuard's "Block third-party Authorization header")
 *   strip the sign-in token from requests to another site. The visitor is
 *   signed in, but the database sees them as signed out. claim_membership may
 *   be run by signed-in callers only, so PostgREST refuses it, with HTTP 401
 *   and code 42501 when the request carried no token at all. (A signed-in
 *   caller who is refused gets 403, and an expired token another code.) So a
 *   401 + 42501 for a visitor with a session is the telltale, and the view
 *   says what's likely wrong and what to allow, instead of "Can't reach…".
 *   In production the site's /api proxy keeps this from happening; the
 *   message is the fallback, and what dev shows (it talks to Supabase directly).
 *
 * THE INVITE TOKEN
 *   An invite link is the site's address plus ?invite=<token>. At start-up
 *   the token is saved (registration.js), because sign-in can come back
 *   without it. The claim gets the address's token, or the saved one. Once a
 *   claim lets the visitor in, the saved copy is forgotten and the token is
 *   removed from the address bar, so a copied address can't pass the
 *   invitation on. After a refused claim both stay, for signing in with
 *   another address.
 *
 * SECURITY
 *   Which view is shown is convenience only. Row Level Security (ISSUE-003)
 *   is what stops a non-member or non-admin reading or changing anything. See
 *   router.js.
 *
 * HOW IT FITS
 *   Runs in the browser with no build step (ADR-005). Two globals come from the
 *   classic scripts loaded before it: CONFIG (config.js) and supabase (the
 *   pinned Supabase CDN bundle). supabase.js reads them. router.js decides
 *   what to show; this file shows it. Feature modules (feed.js, messages.js, …)
 *   take over the placeholder views as their issues land. The browser's
 *   localStorage holds only the theme and a saved invite token.
 */

import { initTheme } from './theme.js';
import { SetupError, configuredSupabaseUrl, getSupabase, renderSetupError } from './supabase.js';
import { ACCOUNT, VIEW, isAuthCallback, navLinks, parseRoute, readAuthCallbackError, resolveView } from './router.js';
import { renderLanding } from './landing.js';
import { INVITE_PARAM, logOut as logOutThisBrowser, parseInviteToken, siteBaseUrl } from './auth.js';
import { browserStorage, forgetInviteToken, recallInviteToken, rememberInviteToken, renderRegistration } from './registration.js';
import { renderFeed } from './feed.js';
import { renderBoard } from './messages.js';
import { renderSidebar } from './sidebar.js';
import { renderRules } from './rules.js';
import { renderProfile } from './profile.js';
import { renderAdmin } from './admin.js';
import { createElement as create } from './util.js';

/** The site's name: the whole <title> on the home and landing pages, the suffix elsewhere. */
export const SITE_NAME = 'Board Game Olympics';

/** id of the <main> element that views render into (index.html). */
const APP_ROOT_ID = 'app';

/** ids of the header's nav and Log out button (index.html). Both ship hidden. */
export const NAV_ID = 'site-nav';
export const LOGOUT_BUTTON_ID = 'logout-button';

/** Between the page name and the site name in <title>: "Rules · Board Game Olympics". */
const TITLE_SEPARATOR = ' · ';

/**
 * The supabase-js auth events that can mean a different person (or nobody)
 * is now signed in. The others (INITIAL_SESSION, TOKEN_REFRESHED,
 * USER_UPDATED, …) never change who it is.
 */
const AUTH_EVENTS_THAT_CHANGE_WHO = new Set(['SIGNED_IN', 'SIGNED_OUT']);

/**
 * supabase-js's name for "couldn't reach Supabase" (a network failure or a
 * 5xx). getSession() returns it when an expired session couldn't be renewed;
 * supabase-js keeps the session to try again later, so it isn't a sign-out.
 */
const RETRYABLE_AUTH_ERROR_NAME = 'AuthRetryableFetchError';

/** The database function that decides who's in (db/migrations/005_membership.sql). */
const CLAIM_MEMBERSHIP_RPC = 'claim_membership';

/**
 * PostgREST's answer to a call that arrived with no sign-in token: HTTP 401
 * and SQLSTATE 42501, insufficient privilege. See BLOCKED TOKEN in the header.
 */
const HTTP_UNAUTHORIZED = 401;
const INSUFFICIENT_PRIVILEGE = '42501';

/** claim_membership's outcomes. The first three mean the caller has a profile. */
const CLAIM_OUTCOME = Object.freeze({
  EXISTING: 'existing',
  LINKED: 'linked',
  CREATED: 'created',
  NOT_INVITED: 'not_invited',
  DEACTIVATED: 'deactivated',
});
const OUTCOMES_WITH_A_PROFILE = new Set([CLAIM_OUTCOME.EXISTING, CLAIM_OUTCOME.LINKED, CLAIM_OUTCOME.CREATED]);

/** Account states after a claim that let the visitor in: the invite token's job is done. */
const ADMITTED_STATES = new Set([ACCOUNT.MEMBER, ACCOUNT.NEEDS_REGISTRATION]);

/* ------------------------------------------------------------------------- */
/* Start-up                                                                  */
/* ------------------------------------------------------------------------- */

/**
 * Starts the theme, then the Supabase client.
 *
 * Every dependency can be injected so tests can drive it with fakes. The
 * defaults are the real page.
 *
 * @param {object} [options]
 * @param {() => void} [options.startTheme]   Starts the theme toggle (default: initTheme).
 * @param {() => object} [options.getClient]  Returns the Supabase client or throws SetupError (default: getSupabase).
 * @param {Element} [options.appRoot]         Where views and the setup error render (default: #app).
 * @returns {object|null} The Supabase client, or null if it couldn't start and the error is showing.
 */
export function boot({
  startTheme = initTheme,
  getClient = getSupabase,
  appRoot = document.getElementById(APP_ROOT_ID),
} = {}) {
  // First, so the header toggle works on every view, even the setup error.
  startTheme();

  try {
    return getClient();
  } catch (error) {
    // Anything other than a SetupError is a bug: let it surface in the console as usual.
    if (!(error instanceof SetupError)) {
      throw error;
    }
    console.error(error);
    renderSetupError(appRoot, error.problems);
    return null;
  }
}

/* ------------------------------------------------------------------------- */
/* Who is the visitor?                                                       */
/* ------------------------------------------------------------------------- */

/**
 * Claims the signed-in person's membership; see WHO IS A MEMBER in the header.
 * Safe to call on every page load: claiming again changes nothing.
 *
 * @param {object} client  The Supabase client, with a session.
 * @param {object} [session]  Unused: the database knows who's calling from the token.
 * @param {{inviteToken?: string|null}} [options]  The invite link's token, if any.
 * @returns {Promise<{state: string, profile: {id: string, name: string, role: string}|null}>}
 *   MEMBER or NEEDS_REGISTRATION with their profile; NOT_INVITED or DEACTIVATED with none;
 *   TOKEN_BLOCKED with none when the call arrived without the sign-in token (BLOCKED TOKEN, in the header).
 * @throws The PostgREST error, if the database couldn't be asked. That's
 *   "unavailable", never "not invited". Also an Error for an answer it doesn't
 *   recognise, which means the database and this file don't match.
 */
export async function loadMembership(client, session, { inviteToken = null } = {}) {
  const { data, error, status } = await client.rpc(CLAIM_MEMBERSHIP_RPC, { invite_token: inviteToken }).single();
  if (error && status === HTTP_UNAUTHORIZED && error.code === INSUFFICIENT_PRIVILEGE) {
    console.warn(
      'Account: signed in, but the membership check reached the database without the sign-in token ' +
        '(HTTP 401, 42501). Something on this device, probably an ad blocker, removed the Authorization header.',
      error
    );
    return { state: ACCOUNT.TOKEN_BLOCKED, profile: null };
  }
  if (error) {
    throw error;
  }
  const outcome = data?.outcome;
  if (outcome === CLAIM_OUTCOME.NOT_INVITED) {
    return { state: ACCOUNT.NOT_INVITED, profile: null };
  }
  if (outcome === CLAIM_OUTCOME.DEACTIVATED) {
    return { state: ACCOUNT.DEACTIVATED, profile: null };
  }
  if (!OUTCOMES_WITH_A_PROFILE.has(outcome)) {
    throw new Error(`claim_membership: unexpected answer ${JSON.stringify(outcome)}. Is db/migrations/005_membership.sql applied?`);
  }
  const profile = { id: data.id, name: data.name, role: data.role };
  return { state: data.registered ? ACCOUNT.MEMBER : ACCOUNT.NEEDS_REGISTRATION, profile };
}

/**
 * Works out who the visitor is: signed out, a member, signed in without a
 * membership, or unknown because Supabase couldn't be reached.
 *
 * Never throws. Failures are logged and come back as UNAVAILABLE, which
 * shows a Try again button.
 *
 * @param {object} client  The Supabase client.
 * @param {object} [options]
 * @param {(client: object, session: object) => Promise<{state: string, profile: object|null}>} [options.loadMembership]
 * @returns {Promise<{state: string, session: object|null, profile?: object|null}>}
 */
export async function loadAccount(client, { loadMembership: membershipLoader = loadMembership } = {}) {
  let session = null;
  try {
    // Waits for supabase-js to finish starting up, including reading a sign-in fragment from the URL.
    const { data, error } = await client.auth.getSession();
    session = data?.session ?? null;

    if (!session) {
      if (error?.name === RETRYABLE_AUTH_ERROR_NAME) {
        console.warn("Session: couldn't reach Supabase to renew the saved session. Showing Try again.", error);
        return { state: ACCOUNT.UNAVAILABLE, session: null };
      }
      if (error) {
        // supabase-js has already deleted a session the server refused (revoked, or signed out elsewhere).
        console.warn('Session: Supabase refused the saved session, so treating the visitor as signed out.', error);
      }
      return { state: ACCOUNT.SIGNED_OUT, session: null };
    }

    const { state, profile } = await membershipLoader(client, session);
    return { state, profile, session };
  } catch (error) {
    console.error("Account: couldn't find out who is signed in. Showing Try again.", error);
    return { state: ACCOUNT.UNAVAILABLE, session };
  }
}

/* ------------------------------------------------------------------------- */
/* The app                                                                   */
/* ------------------------------------------------------------------------- */

/**
 * Shows the right view for the visitor and the hash route, and keeps it right.
 *
 * Every dependency can be injected so tests can drive it with fakes. The
 * defaults are the real page.
 *
 * @param {object} options
 * @param {object} options.client               The Supabase client, from boot().
 * @param {Element} [options.appRoot]           Where views render (default: #app).
 * @param {Element} [options.nav]               The header nav (default: #site-nav).
 * @param {HTMLButtonElement} [options.logoutButton]  (default: #logout-button)
 * @param {Window} [options.win]                For location, history and hashchange (default: window).
 * @param {{title: string}} [options.doc]       Whose title to set (default: document).
 * @param {Storage|null} [options.storage]     Where the invite token is saved (default: localStorage, or null if blocked).
 * @param {Function} [options.loadMembership]   See loadAccount() (default: loadMembership, with the invite token).
 * @param {string|null} [options.apiHost]       The host Supabase requests go to, named in the "something is
 *   blocking" message: the site's own in production, <ref>.supabase.co on dev (default: from config.js).
 * @returns {Promise<{refresh(): Promise<void>, stop(): void, readonly account: object, readonly callbackError: object|null}>}
 *   Resolves once the first view is showing.
 *   `callbackError` is the error from a failed sign-in's #error=… fragment, if
 *   any (see readAuthCallbackError in router.js).
 */
export async function startApp({
  client,
  appRoot = document.getElementById(APP_ROOT_ID),
  nav = document.getElementById(NAV_ID),
  logoutButton = document.getElementById(LOGOUT_BUTTON_ID),
  win = window,
  doc = document,
  storage = browserStorage(),
  loadMembership: membershipLoader = null,
  apiHost = hostOf(configuredSupabaseUrl()),
}) {
  let account = null;
  let loading = false;
  let stopped = false;
  let callbackError = null;
  // The same error until a view has shown it; then null, so it's explained once.
  let unshownCallbackError = null;
  let subscription = null;
  // Each load gets a number. A load that finishes after a newer one started is
  // stale and is dropped, so the latest sign-in state always wins.
  let loadNumber = 0;
  // What the view showing asked to have done when it goes away (onLeave in its context).
  let leaveCallbacks = [];

  // See THE INVITE TOKEN in the header.
  rememberInviteToken(win.location.search, { storage });
  const currentInviteToken = () => recallInviteToken(win.location.search, { storage });
  const claim = membershipLoader ?? ((givenClient, session) => loadMembership(givenClient, session, { inviteToken: currentInviteToken() }));

  /** Rewrites the fragment without adding a history entry or firing hashchange. Keeps ?invite=… (ISSUE-012). */
  const replaceHash = (hash) => {
    const { pathname, search } = win.location;
    win.history.replaceState(win.history.state, '', `${pathname}${search}${hash}`);
  };

  /** Removes a Supabase callback fragment from the URL, keeping a sign-in error for ISSUE-011 to explain. */
  const takeAuthCallbackFragment = () => {
    const { hash } = win.location;
    if (!isAuthCallback(hash)) {
      return;
    }
    const error = readAuthCallbackError(hash);
    if (error) {
      callbackError = error;
      unshownCallbackError = error;
      console.warn('Sign-in: the sign-in link or provider returned an error.', error);
    } else {
      // supabase-js clears a session fragment it accepts, so one still here was
      // refused (a stale or tampered link), or arrived after start-up and was never read.
      console.warn('Sign-in: Supabase did not accept the session in the URL, so it was removed.');
    }
    replaceHash('');
  };

  /** Once the visitor is in, the invite token has done its job (THE INVITE TOKEN, in the header). */
  const retireInviteToken = () => {
    forgetInviteToken({ storage });
    if (!parseInviteToken(win.location.search)) {
      return; // A malformed ?invite= was never a token; leave the address alone.
    }
    const params = new URLSearchParams(win.location.search);
    params.delete(INVITE_PARAM);
    const search = params.toString();
    const { pathname, hash } = win.location;
    win.history.replaceState(win.history.state, '', `${pathname}${search ? `?${search}` : ''}${hash}`);
  };

  /** supabase-js clears a fragment with `location.hash = ''`, which leaves "…/#" in the address bar. */
  const tidyEmptyFragment = () => {
    if (win.location.hash === '' && win.location.href.endsWith('#')) {
      replaceHash('');
    }
  };

  const setHeaderForLoading = () => {
    nav.replaceChildren();
    nav.hidden = true;
    logoutButton.hidden = true;
  };

  /**
   * What the sign-in views need from the URL: a failed sign-in to explain, the
   * invite token, and where sign-ins should come back to (auth.js).
   * Only read after getSession() has returned (see ORDER MATTERS above).
   */
  const takeSignInContext = () => {
    const signIn = {
      callbackError: unshownCallbackError,
      // The address's token, or the one saved before sign-in (registration.js).
      inviteToken: currentInviteToken(),
      baseUrl: siteBaseUrl(win.location.href),
    };
    unshownCallbackError = null;
    return signIn;
  };

  /** Lets the view showing clean up, e.g. stop its infinite scroll, before it's replaced. */
  const leaveView = () => {
    const callbacks = leaveCallbacks;
    leaveCallbacks = [];
    for (const callback of callbacks) {
      callback();
    }
  };

  const show = (view, route, { moveFocus, signIn = {} }) => {
    leaveView();
    const details = VIEWS[view];
    const onLeave = (callback) => {
      leaveCallbacks.push(callback);
    };
    const content = details.render({ doc: appRoot.ownerDocument, client, account, route, retry: refresh, onLeave, logOut, apiHost, ...signIn });
    if (details.memberLayout) {
      showInMemberLayout(appRoot, content, client);
    } else {
      appRoot.replaceChildren(content);
    }
    doc.title = details.title ? `${details.title}${TITLE_SEPARATOR}${SITE_NAME}` : SITE_NAME;
    if (moveFocus) {
      // After a click in the nav, take screen readers (and the scroll position) to the new page.
      content.querySelector('h1')?.focus();
    }
  };

  /** Shows the view for the current URL. Does nothing while the visitor is still being worked out. */
  const render = ({ moveFocus = false } = {}) => {
    if (stopped || loading) {
      return;
    }
    takeAuthCallbackFragment();
    tidyEmptyFragment();
    const route = parseRoute(win.location.hash);
    const { view, hash } = resolveView(route, account);
    if (hash !== null && hash !== win.location.hash) {
      replaceHash(hash);
    }
    renderNav(nav, route, account);
    logoutButton.hidden = !account.session;
    show(view, route, { moveFocus, signIn: takeSignInContext() });
  };

  /** Works out who the visitor is (again), showing "Loading…" meanwhile, then renders. */
  async function refresh() {
    loadNumber += 1;
    const thisLoad = loadNumber;
    loading = true;
    setHeaderForLoading();
    show(VIEW.LOADING, null, { moveFocus: false });

    const next = await loadAccount(client, { loadMembership: claim });
    if (stopped || thisLoad !== loadNumber) {
      return;
    }
    account = next;
    loading = false;
    if (ADMITTED_STATES.has(account.state)) {
      retireInviteToken();
    }
    render();
  }

  const onHashChange = () => render({ moveFocus: true });

  const onAuthEvent = (event, session) => {
    if (!AUTH_EVENTS_THAT_CHANGE_WHO.has(event)) {
      return;
    }
    // supabase-js warns that calling it from inside this callback can deadlock,
    // so the reload runs just after.
    setTimeout(() => {
      if (stopped) {
        return;
      }
      const samePerson = (session?.user?.id ?? null) === (account?.session?.user?.id ?? null);
      // While a load is running, `account` may already be out of date, so reload to be sure.
      if (samePerson && !loading) {
        return;
      }
      refresh();
    }, 0);
  };

  const logOut = async () => {
    logoutButton.disabled = true;
    // Never throws; deletes the session cookies, and logs any failure.
    await logOutThisBrowser(client);
    logoutButton.disabled = false;
    replaceHash(''); // Start the next visit from the bare address.
    // Shows what's actually true now: the landing page, unless signing out failed.
    await refresh();
  };
  const onLogoutClick = () => {
    logOut();
  };

  await refresh();

  // Only now: the first view must come from getSession(), not from an event racing it.
  ({
    data: { subscription },
  } = client.auth.onAuthStateChange(onAuthEvent));
  win.addEventListener('hashchange', onHashChange);
  logoutButton.addEventListener('click', onLogoutClick);

  return {
    refresh,
    stop() {
      stopped = true;
      leaveView();
      win.removeEventListener('hashchange', onHashChange);
      logoutButton.removeEventListener('click', onLogoutClick);
      subscription?.unsubscribe();
    },
    get account() {
      return account;
    },
    get callbackError() {
      return callbackError;
    },
  };
}

/* ------------------------------------------------------------------------- */
/* Header                                                                    */
/* ------------------------------------------------------------------------- */

/**
 * Fills the header nav: Home, Rules, Profile (and Admin for the admin), with
 * aria-current="page" on the page showing. Empty and hidden for anyone who
 * isn't a member.
 *
 * @param {Element} nav  The <nav> (#site-nav).
 * @param {object} route  From parseRoute().
 * @param {object} account  From loadAccount().
 */
export function renderNav(nav, route, account) {
  const links = navLinks(route, account);
  const doc = nav.ownerDocument;
  if (links.length === 0) {
    nav.replaceChildren();
    nav.hidden = true;
    return;
  }
  const items = links.map((link) =>
    create(doc, 'li', {}, create(doc, 'a', { href: link.hash, 'aria-current': link.current ? 'page' : null }, link.label))
  );
  nav.replaceChildren(create(doc, 'ul', { class: 'site-nav-list' }, ...items));
  nav.hidden = false;
}

/* ------------------------------------------------------------------------- */
/* Views                                                                     */
/* ------------------------------------------------------------------------- */

/*
 * Each view's render function gets { doc, client, account, route, retry, onLeave,
 * logOut, apiHost } and returns one element marked with data-view. logOut() does
 * what the header's Log out button does. apiHost is where Supabase requests go
 * (startApp), or null. Views drawn after the visitor is known also get
 * { callbackError, inviteToken, baseUrl } for signing in (takeSignInContext in
 * startApp); inviteToken is the address's, or the one saved before sign-in.
 * Text always goes in as text nodes, never as HTML (util.js's createElement).
 * onLeave(callback) runs the callback when the view is replaced or the app
 * stops: use it to stop anything that would outlive the page, such as an
 * infinite scroll.
 *
 * Most are placeholders until their issue lands. To take one over, import the
 * feature module's render function and put it in VIEWS in place of the
 * placeholder.
 */

/** A page's main heading. tabindex="-1" lets the app move focus to it after navigation. */
function pageHeading(doc, text, attributes = {}) {
  return create(doc, 'h1', { tabindex: '-1', ...attributes }, text);
}

/** Visible marker for content a later issue builds. */
function placeholder(doc, what, issue) {
  return create(doc, 'p', { class: 'placeholder' }, `[Placeholder: ${what}, built in ${issue}]`);
}

function renderLoading({ doc }) {
  return create(doc, 'p', { class: 'app-status', role: 'status', 'data-view': VIEW.LOADING }, 'Loading…');
}

/**
 * Signed in, but not let in: never invited, an invite link that didn't work,
 * or removed by the host. Says which, and offers Log out, so the visitor can
 * sign in with another address. The session stays until they do: Row Level
 * Security gives it nothing, and if the host invites them meanwhile, a reload
 * lets them in.
 */
function renderNotInvited({ doc, account, inviteToken, logOut }) {
  const reason = account.state;
  const view = create(doc, 'section', { class: 'app-message', 'data-view': VIEW.NOT_INVITED, 'data-reason': reason });
  const logOutButton = create(doc, 'button', { type: 'button', class: 'app-message-button' }, 'Log out');
  logOutButton.addEventListener('click', () => {
    logOutButton.disabled = true;
    logOut();
  });

  if (reason === ACCOUNT.DEACTIVATED) {
    view.append(
      pageHeading(doc, 'This account has been deactivated'),
      create(doc, 'p', {}, `The host has removed this account from ${SITE_NAME}. If you think that's a mistake, get in touch with them.`),
      logOutButton
    );
    return view;
  }

  const email = account.session?.user?.email;
  const who = email ? 'that address' : 'this account';
  const notInvited = inviteToken
    ? // A token was claimed with, so the link is what failed (005_membership.sql says why it can).
      `The invite link you used has been used up, cancelled, or is from an earlier year, and ${who} has no invitation of its own.`
    : `${SITE_NAME} is invitation-only, and ${who} hasn't been invited.`;
  const signedInAs = email
    ? create(doc, 'p', {}, "You're signed in as ", create(doc, 'strong', {}, email), `. ${notInvited}`)
    : create(doc, 'p', {}, `You're signed in. ${notInvited}`);
  view.append(
    pageHeading(doc, "You're not on the guest list"),
    signedInAs,
    create(doc, 'p', {}, 'If your invitation went to a different address, log out and sign in with that one. Otherwise, ask the host for a new invitation.'),
    logOutButton
  );
  return view;
}

function renderUnavailable({ doc, retry }) {
  const tryAgain = create(doc, 'button', { type: 'button', class: 'app-message-button' }, 'Try again');
  tryAgain.addEventListener('click', () => {
    retry();
  });
  return create(
    doc,
    'section',
    { class: 'app-message', role: 'alert', 'data-view': VIEW.UNAVAILABLE },
    pageHeading(doc, `Can't reach ${SITE_NAME}`),
    create(doc, 'p', {}, 'Check your internet connection, then try again.'),
    tryAgain
  );
}

/**
 * Signed in, but the sign-in token never reached the database (BLOCKED TOKEN,
 * in the header). Says it's probably an ad blocker on this device, what to
 * allow or switch off, and offers Try again. The header keeps Log out.
 * `apiHost` goes in as text.
 */
function renderTokenBlocked({ doc, retry, apiHost }) {
  const tryAgain = create(doc, 'button', { type: 'button', class: 'app-message-button' }, 'Try again');
  tryAgain.addEventListener('click', () => {
    retry();
  });
  const address = apiHost ? create(doc, 'strong', {}, apiHost) : "this site's address";
  return create(
    doc,
    'section',
    { class: 'app-message', role: 'alert', 'data-view': VIEW.TOKEN_BLOCKED },
    pageHeading(doc, `Something on this device is blocking ${SITE_NAME}`),
    create(
      doc,
      'p',
      {},
      "You're signed in, but your sign-in isn't reaching the site. Something on this device removed it, " +
        'probably an ad blocker or privacy app, such as AdGuard.'
    ),
    create(
      doc,
      'p',
      {},
      'To fix it, allow ',
      address,
      ' in that app, or turn off its option that blocks Authorization headers. In AdGuard it\'s ' +
        'Stealth Mode → Block third-party Authorization header. Then try again.'
    ),
    tryAgain
  );
}

/** The host name in a URL, or null. For apiHost: where Supabase requests go. */
function hostOf(url) {
  return url && URL.canParse(url) ? new URL(url).host : null;
}

/** The dashboard: activity feed, then message board (SPEC § Logged-In View). */
function renderHome({ doc, client, account, onLeave }) {
  const section = (id, heading, body) =>
    create(
      doc,
      'section',
      { class: 'dashboard-section', id, 'aria-labelledby': `${id}-heading` },
      create(doc, 'h2', { id: `${id}-heading` }, heading),
      body
    );
  return create(
    doc,
    'div',
    { class: 'dashboard', 'data-view': VIEW.HOME },
    // The page has no visible title, but screen-reader users navigate by headings.
    pageHeading(doc, 'Dashboard', { class: 'visually-hidden' }),
    section('activity-feed', 'Activity', renderFeed({ doc, client, onLeave })), // feed.js (ISSUE-018)
    section('message-board', 'Message board', renderBoard({ doc, client, account, onLeave })) // messages.js (ISSUE-016)
  );
}

/** A member page that is just a heading and a placeholder for now. */
function memberPage(view, heading, what, issue) {
  return ({ doc }) => create(doc, 'section', { class: 'page', 'data-view': view }, pageHeading(doc, heading), placeholder(doc, what, issue));
}

/**
 * Every view. `title` is the page name in <title> (null: just the site name).
 * `memberLayout` views render inside the shared layout with the sidebar.
 */
const VIEWS = Object.freeze({
  [VIEW.LOADING]: { title: null, memberLayout: false, render: renderLoading },
  [VIEW.LANDING]: { title: null, memberLayout: false, render: renderLanding }, // landing.js (ISSUE-010)
  [VIEW.REGISTRATION]: { title: 'Welcome', memberLayout: false, render: renderRegistration }, // registration.js (ISSUE-012)
  [VIEW.NOT_INVITED]: { title: 'Not invited', memberLayout: false, render: renderNotInvited },
  [VIEW.UNAVAILABLE]: { title: "Can't connect", memberLayout: false, render: renderUnavailable },
  [VIEW.TOKEN_BLOCKED]: { title: 'Sign-in blocked', memberLayout: false, render: renderTokenBlocked },
  [VIEW.HOME]: { title: null, memberLayout: true, render: renderHome },
  [VIEW.RULES]: { title: 'Rules', memberLayout: true, render: renderRules }, // rules.js (ISSUE-019)
  [VIEW.PROFILE]: { title: 'Profile', memberLayout: true, render: renderProfile }, // profile.js (ISSUE-014; the flag upload is ISSUE-015)
  [VIEW.ADMIN]: {
    title: 'Admin',
    memberLayout: true,
    render: renderAdmin, // admin.js (ISSUE-020); its panels in ISSUE-021 to ISSUE-028
  },
});

/* ------------------------------------------------------------------------- */
/* Member layout                                                             */
/* ------------------------------------------------------------------------- */

/** Classes that mark the shared member layout and its page slot. */
const MEMBER_LAYOUT_CLASS = 'member-layout';
const MEMBER_PAGE_CLASS = 'member-page';

/**
 * Puts `content` in the member layout's page slot. The layout (and so the
 * sidebar) is built once and kept while the visitor moves between member
 * pages, so the sidebar's data is fetched once per page load (A9).
 */
function showInMemberLayout(appRoot, content, client) {
  const existingPage = appRoot.querySelector(`:scope > .${MEMBER_LAYOUT_CLASS} > .${MEMBER_PAGE_CLASS}`);
  if (existingPage) {
    existingPage.replaceChildren(content);
    return;
  }
  const doc = appRoot.ownerDocument;
  // Built in full before insertion, so the page appears in one step.
  const layout = create(
    doc,
    'div',
    { class: MEMBER_LAYOUT_CLASS },
    renderSidebar({ doc, client }), // sidebar.js (ISSUE-013)
    create(doc, 'div', { class: MEMBER_PAGE_CLASS }, content)
  );
  appRoot.replaceChildren(layout);
}

/* ------------------------------------------------------------------------- */

// The test page (tests/index.html) imports app modules to test their functions,
// and marks itself with data-test-page so that importing never starts the real app.
const IS_TEST_PAGE = document.documentElement.hasAttribute('data-test-page');
if (!IS_TEST_PAGE) {
  const client = boot();
  if (client) {
    startApp({ client }).catch((error) => {
      // A bug: startApp() handles connection and sign-in failures itself.
      console.error('Board Game Olympics failed to start.', error);
    });
  }
}
