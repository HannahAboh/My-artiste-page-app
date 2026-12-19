// Reads and writes accounts in Supabase. Needs SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY.
// This key can see everything, so it only ever lives in Cloudflare's secret settings, never in the website code.

/** Just "https://xyz.supabase.co", even if the saved address has /rest/v1/ or spaces on it. */
export function supabaseBase(env) {
  const raw = String(env.SUPABASE_URL || "").trim();
  if (!raw) return "";
  try { return new URL(/^https?:\/\//i.test(raw) ? raw : `https://${raw}`).origin; } catch { return raw.replace(/\/+$/, ""); }
}

export function makeStore(env, fetcher = fetch) {
  const base = supabaseBase(env);
  const key = env.SUPABASE_SERVICE_ROLE_KEY;
  async function call(path, { method = "GET", body, headers = {} } = {}) {
    if (!base || !key) throw new Error("SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY is not set");
    const r = await fetcher(base + path, {
      method,
      headers: { apikey: key, Authorization: `Bearer ${key}`, "Content-Type": "application/json", ...headers },
      body: body ? JSON.stringify(body) : undefined,
    });
    const text = await r.text();
    const data = text ? JSON.parse(text) : null;
    if (!r.ok) { const e = new Error(`Supabase ${r.status} on ${method} ${path.split("?")[0]}: ${data?.msg || data?.message || text}`); e.status = r.status; e.data = data; throw e; }
    return data;
  }
  const where = filter => Object.entries(filter).map(([k, v]) => `${k}=eq.${encodeURIComponent(v)}`).join("&");
  const one = rows => (Array.isArray(rows) ? rows[0] || null : rows);

  return {
    async findAccount(filter) {
      if (Object.values(filter).some(v => v == null || v === "")) return null;
      return one(await call(`/rest/v1/accounts?${where(filter)}&limit=1`));
    },
    // --- private beta (beta.js) ---
    async betaAccounts(limit = 1000) {
      return call(`/rest/v1/accounts?beta=eq.true&order=created_at.desc&limit=${Number(limit) || 1000}`);
    },
    /** A small saved setting (the settings table), or null. */
    async getSetting(key) {
      return one(await call(`/rest/v1/settings?key=eq.${encodeURIComponent(key)}&limit=1`))?.value ?? null;
    },
    async setSetting(key, value) {
      await call("/rest/v1/settings?on_conflict=key", { method: "POST", body: { key, value, updated_at: new Date().toISOString() }, headers: { Prefer: "resolution=merge-duplicates" } });
    },
    // --- the owner's dashboard (owner.js): everyone, without card or subscription secrets ---
    async allAccounts() {
      const cols = "id,email,full_name,artist_name,spotify_name,slug,plan,status,paid_until,grace_until,free_until,subscription_code,cancel_at_period_end,country,currency,beta,onboarded,created_at";
      return call(`/rest/v1/accounts?select=${cols}&order=created_at.desc&limit=5000`);
    },
    async allPayments() {
      return call("/rest/v1/payments?select=reference,account_id,email,plan,amount,currency,paid_at&order=paid_at.desc&limit=5000");
    },
    async paidDomains() {
      return call("/rest/v1/domains?select=account_id,domain,price,currency,email,paid_at,status&paid_at=not.is.null&order=paid_at.desc&limit=2000");
    },
    async accountsByStatus(status) {
      return call(`/rest/v1/accounts?status=eq.${status}&limit=1000`);
    },
    async createAccount(row) {
      return one(await call("/rest/v1/accounts", { method: "POST", body: row, headers: { Prefer: "return=representation" } }));
    },
    async updateAccount(id, patch) {
      return one(await call(`/rest/v1/accounts?id=eq.${id}`, { method: "PATCH", body: patch, headers: { Prefer: "return=representation" } }));
    },
    /** Returns false when this payment was already recorded. */
    async addPayment(row) {
      const rows = await call("/rest/v1/payments?on_conflict=reference", {
        method: "POST", body: row, headers: { Prefer: "return=representation,resolution=ignore-duplicates" },
      });
      return Array.isArray(rows) && rows.length > 0;
    },
    async linkPayment(reference, accountId) {
      await call(`/rest/v1/payments?reference=eq.${encodeURIComponent(reference)}`, { method: "PATCH", body: { account_id: accountId } });
    },
    // --- artist pages (draft and live settings) ---
    async getPage(accountId) {
      return one(await call(`/rest/v1/pages?account_id=eq.${encodeURIComponent(accountId)}&limit=1`));
    },
    async savePage(accountId, patch) {
      return one(await call("/rest/v1/pages?on_conflict=account_id", {
        method: "POST", body: { account_id: accountId, ...patch, updated_at: new Date().toISOString() },
        headers: { Prefer: "return=representation,resolution=merge-duplicates" },
      }));
    },
    // --- earlier versions of a page + what the owner changed (owner "open an artist's dashboard", 17 Dec 2026) ---
    async addVersion(row) {
      return one(await call("/rest/v1/page_versions", { method: "POST", body: row, headers: { Prefer: "return=representation" } }));
    },
    /** Newest first, without the page settings themselves (they're big). */
    async versions(accountId, limit = 40) {
      const rows = await call(`/rest/v1/page_versions?account_id=eq.${encodeURIComponent(accountId)}&select=id,by_owner,note,created_at&order=created_at.desc&limit=${limit}`);
      return (rows || []).sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)));
    },
    async latestVersion(accountId) {
      const rows = await call(`/rest/v1/page_versions?account_id=eq.${encodeURIComponent(accountId)}&order=created_at.desc&limit=1`);
      return (rows || []).sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)))[0] || null;
    },
    async getVersion(accountId, id) {
      return one(await call(`/rest/v1/page_versions?account_id=eq.${encodeURIComponent(accountId)}&id=eq.${encodeURIComponent(id)}&limit=1`));
    },
    async deleteVersions(ids) {
      if (!ids.length) return;
      await call(`/rest/v1/page_versions?id=in.(${ids.map(encodeURIComponent).join(",")})`, { method: "DELETE" });
    },
    // --- Terms of Service acceptances (terms.js): kept even if the account is deleted, as proof ---
    async addTermsAcceptance(row) {
      await call("/rest/v1/terms_acceptances", { method: "POST", body: row });
    },
    async termsAccepted(email, version) {
      return !!one(await call(`/rest/v1/terms_acceptances?select=id&email=eq.${encodeURIComponent(email)}&version=eq.${encodeURIComponent(version)}&limit=1`));
    },
    async addOwnerLog(row) {
      await call("/rest/v1/owner_log", { method: "POST", body: row });
    },
    async ownerLog(accountId, limit = 40) {
      const rows = await call(`/rest/v1/owner_log?account_id=eq.${encodeURIComponent(accountId)}&order=created_at.desc&limit=${limit}`);
      return (rows || []).sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)));
    },
    async findAccountByDomain(host) {
      return one(await call(`/rest/v1/accounts?custom_domain=eq.${encodeURIComponent(host)}&limit=1`));
    },
    // --- mailing list ---
    /** Returns false when this email was already on the artist's list. */
    async addFan(row) {
      const rows = await call("/rest/v1/fans?on_conflict=account_id,email", {
        method: "POST", body: row, headers: { Prefer: "return=representation,resolution=ignore-duplicates" },
      });
      return Array.isArray(rows) && rows.length > 0;
    },
    async listFans(accountId) {
      return call(`/rest/v1/fans?account_id=eq.${encodeURIComponent(accountId)}&order=created_at.desc&limit=10000`);
    },
    /** A fan's "Leave this list" link: removes them if the secret matches. Returns true if a row went. */
    async leaveList(id, key) {
      if (!/^\d{1,15}$/.test(String(id)) || !/^[A-Za-z0-9]{16,64}$/.test(String(key))) return false;
      const rows = await call(`/rest/v1/fans?id=eq.${encodeURIComponent(id)}&leave_key=eq.${encodeURIComponent(key)}`, { method: "DELETE", headers: { Prefer: "return=representation" } });
      return Array.isArray(rows) && rows.length > 0;
    },
    async removeFan(accountId, id) {
      await call(`/rest/v1/fans?account_id=eq.${encodeURIComponent(accountId)}&id=eq.${encodeURIComponent(id)}`, { method: "DELETE" });
    },
    // --- earnings (donations now, merch orders later) ---
    /** Returns false when this payment was already recorded. */
    async addEarning(row) {
      const rows = await call("/rest/v1/earnings?on_conflict=reference", {
        method: "POST", body: row, headers: { Prefer: "return=representation,resolution=ignore-duplicates" },
      });
      return Array.isArray(rows) && rows.length > 0;
    },
    /** One donation or order payment by its Paystack reference (to find whose it was when a fan's bank disputes it). */
    async findEarning(reference) {
      return one(await call(`/rest/v1/earnings?reference=eq.${encodeURIComponent(reference)}&limit=1`));
    },
    async listEarnings(accountId) {
      return call(`/rest/v1/earnings?account_id=eq.${encodeURIComponent(accountId)}&order=paid_at.desc&limit=5000`);
    },
    // --- merch orders (see shop.js) ---
    async addOrder(row) {
      return one(await call("/rest/v1/orders", { method: "POST", body: row, headers: { Prefer: "return=representation" } }));
    },
    async findOrder(filter) {
      if (Object.values(filter).some(v => v == null || v === "")) return null;
      return one(await call(`/rest/v1/orders?${where(filter)}&limit=1`));
    },
    /** onlyIf: change it only while the order still has that status, or one of a list (so a payment is counted once,
     *  and an order can't be accepted and cancelled at the same moment). Returns the order, or null. */
    async updateOrder(id, patch, { onlyIf } = {}) {
      const only = !onlyIf ? "" : Array.isArray(onlyIf) ? `&status=in.(${onlyIf.map(encodeURIComponent).join(",")})` : `&status=eq.${encodeURIComponent(onlyIf)}`;
      const rows = await call(`/rest/v1/orders?id=eq.${encodeURIComponent(id)}${only}`, { method: "PATCH", body: patch, headers: { Prefer: "return=representation" } });
      return one(rows);
    },
    /** paidOnly: just paid orders. statuses: only these (for stock: paid ones, and accepted ones waiting to be paid). */
    async listOrders(accountId, { paidOnly = false, statuses } = {}) {
      const st = paidOnly ? "&status=eq.paid" : statuses ? `&status=in.(${statuses.map(encodeURIComponent).join(",")})` : "";
      return call(`/rest/v1/orders?account_id=eq.${encodeURIComponent(accountId)}${st}&order=created_at.desc&limit=5000`);
    },
    /** Orders whose 24 hours ran out: requests nobody answered, accepted orders nobody paid (the hourly check). */
    async dueOrders(status, field, beforeIso) {
      return call(`/rest/v1/orders?status=eq.${encodeURIComponent(status)}&${field}=lt.${encodeURIComponent(beforeIso)}&order=created_at.asc&limit=500`);
    },
    /** Paid orders not sent yet (the morning-of-delivery reminder and the late check, 18 Dec). */
    async paidUnsent() {
      return call("/rest/v1/orders?status=eq.paid&sent_at=is.null&order=created_at.asc&limit=1000");
    },
    /** Paid orders with a problem report that isn't sorted yet (to know when an artist's merch money can flow again). */
    async openReports(accountId) {
      return call(`/rest/v1/orders?account_id=eq.${encodeURIComponent(accountId)}&report=not.is.null&status=eq.paid&order=created_at.desc&limit=200`)
        .then(rows => (rows || []).filter(o => o.report && !o.report.sorted));
    },
    /** Every unsorted problem report, for the owner's page. */
    async allOpenReports() {
      return call("/rest/v1/orders?report=not.is.null&status=eq.paid&order=created_at.desc&limit=500").then(rows => (rows || []).filter(o => o.report && !o.report.sorted));
    },
    /** Stores waiting for the owner to check them. */
    // artists with a bank connected to Paystack (for moving everyone to weekly payouts, 18 Dec)
    async accountsWithBank() {
      return call("/rest/v1/accounts?payout_subaccount=not.is.null&select=id,payout_subaccount,payout_schedule&limit=5000");
    },
    async storesWaiting() {
      return call("/rest/v1/accounts?store_status=in.(waiting,paused)&order=created_at.desc&limit=500");
    },
    // --- domains bought from the dashboard (domains.js) ---
    async addDomain(row) {
      return one(await call("/rest/v1/domains", { method: "POST", body: row, headers: { Prefer: "return=representation" } }));
    },
    async findDomain(filter) {
      if (Object.values(filter).some(v => v == null || v === "")) return null;
      return one(await call(`/rest/v1/domains?${where(filter)}&limit=1`));
    },
    /** onlyIf: change it only while it still has this status (so two payment notices can't both buy it). */
    async updateDomain(id, patch, { onlyIf } = {}) {
      return one(await call(`/rest/v1/domains?id=eq.${encodeURIComponent(id)}${onlyIf ? `&status=eq.${encodeURIComponent(onlyIf)}` : ""}`, { method: "PATCH", body: patch, headers: { Prefer: "return=representation" } }));
    },
    async listDomains(accountId) {
      return call(`/rest/v1/domains?account_id=eq.${encodeURIComponent(accountId)}&order=created_at.desc&limit=50`);
    },
    async domainsByStatus(list) {
      return call(`/rest/v1/domains?status=in.(${list.map(encodeURIComponent).join(",")})&limit=1000`);
    },
    // --- booking requests from the artist's page ---
    async addBooking(row) {
      return one(await call("/rest/v1/bookings", { method: "POST", body: row, headers: { Prefer: "return=representation" } }));
    },
    async listBookings(accountId) {
      return call(`/rest/v1/bookings?account_id=eq.${encodeURIComponent(accountId)}&order=created_at.desc&limit=2000`);
    },
    /** Event registrations made with this email since then, on every artist's page (pen test 3: one inbox can't be flooded). */
    async countRegistrationsTo(email, sinceIso) {
      return (await call(`/rest/v1/bookings?email=eq.${encodeURIComponent(email)}&kind=eq.Registration&created_at=gte.${encodeURIComponent(sinceIso)}&select=id&limit=20`)).length;
    },
    async countRecentBookings(accountId, sinceIso, kind = "") {
      // kind "Registration" counts event registrations; without it, everything else (booking requests)
      const k = kind ? `&kind=eq.${encodeURIComponent(kind)}` : `&kind=neq.Registration`;
      return (await call(`/rest/v1/bookings?account_id=eq.${encodeURIComponent(accountId)}${k}&created_at=gte.${encodeURIComponent(sinceIso)}&select=id&limit=${kind ? 1001 : 60}`)).length;
    },
    /** Someone already registered for this event with this email? (registrations are kept with bookings: venue = the event's id) */
    async findRegistration(accountId, eventId, email) {
      return one(await call(`/rest/v1/bookings?account_id=eq.${encodeURIComponent(accountId)}&kind=eq.Registration&venue=eq.${encodeURIComponent(eventId)}&email=eq.${encodeURIComponent(email)}&select=id&limit=1`));
    },
    async updateBooking(accountId, id, patch) {
      await call(`/rest/v1/bookings?account_id=eq.${encodeURIComponent(accountId)}&id=eq.${encodeURIComponent(id)}`, { method: "PATCH", body: patch });
    },
    // --- photos (the files live in Cloudflare R2; this keeps count per artist) ---
    async addPhoto(row) {
      await call("/rest/v1/photos", { method: "POST", body: row });
    },
    async listPhotos(accountId) {
      return call(`/rest/v1/photos?account_id=eq.${encodeURIComponent(accountId)}&order=created_at.desc&limit=1000`);
    },
    async removePhoto(accountId, key) {
      const rows = await call(`/rest/v1/photos?account_id=eq.${encodeURIComponent(accountId)}&key=eq.${encodeURIComponent(key)}`, { method: "DELETE", headers: { Prefer: "return=representation" } });
      return Array.isArray(rows) && rows.length > 0;
    },
    /** A cheap read so Supabase's free plan never pauses for being idle. */
    async ping() {
      await call("/rest/v1/accounts?select=id&limit=1");
    },
    /** Makes the login (if new) and a one-time link to set a password. */
    async createLoginLink(email) {
      const make = type => call("/auth/v1/admin/generate_link", { method: "POST", body: { type, email } });
      let res, type = "invite";
      try { res = await make("invite"); }
      catch (e) {
        if (e.status !== 422 && e.status !== 400) throw e;
        type = "recovery"; // they already have a login: send a "set a new password" link instead
        res = await make("recovery");
      }
      const tokenHash = res.hashed_token || res.properties?.hashed_token;
      const userId = res.id || res.user?.id;
      // Pen test 2, 18 Dec: a login that was never confirmed may have been made by someone else first (anyone can sign up
      // to Supabase with an email they don't own, choosing the password). Before this link confirms it, that password is
      // replaced with a random one nobody knows, so only the person with the email gets in (they set their own next).
      if (type === "recovery" && userId) {
        const u = await this.getUser(userId).catch(() => null), who = u?.user || u;
        // Pen test 3, 19 Dec: also a login no account of ours belongs to yet. We never make logins with a password, so
        // a password on such a login was chosen by whoever signed up to Supabase directly, maybe not the email's owner.
        const ours = who ? await this.findAccount({ user_id: userId }).catch(() => null) : null;
        if (who && ((!who.email_confirmed_at && !who.last_sign_in_at) || !ours)) {
          const pw = [...crypto.getRandomValues(new Uint8Array(24))].map(b => b.toString(16).padStart(2, "0")).join("");
          await this.updateUser(userId, { password: pw });
        }
      }
      if (!tokenHash) throw new Error("Supabase did not return a login link");
      return { type, tokenHash, userId };
    },
    /** Deletes an artist's account. The database deletes their page, photos list, fans, orders, bookings and the rest with it
     *  (on delete cascade); payments stay, without the account, so the owner's income numbers don't change. */
    async deleteAccount(id) {
      const rows = await call(`/rest/v1/accounts?id=eq.${encodeURIComponent(id)}`, { method: "DELETE", headers: { Prefer: "return=representation" } });
      return Array.isArray(rows) && rows.length > 0;
    },
    /** Deletes a login, so the same email can sign up again from scratch. A login that's already gone is fine. */
    async deleteUser(id) {
      try { await call(`/auth/v1/admin/users/${encodeURIComponent(id)}`, { method: "DELETE" }); }
      catch (e) { if (e.status !== 404) throw e; }
    },
    /** A login, looked up by its id (to see whether it has ever signed in). */
    async getUser(id) {
      return call(`/auth/v1/admin/users/${encodeURIComponent(id)}`);
    },
    /** Changes a login's settings as the admin (here: marks "still needs a password" after signing in from the payment screen). */
    async updateUser(id, patch) {
      return call(`/auth/v1/admin/users/${encodeURIComponent(id)}`, { method: "PUT", body: patch });
    },
    /** The signed-in person behind a login token, or null. */
    async userFromToken(jwt) {
      if (!jwt) return null;
      try {
        const r = await fetcher(`${base}/auth/v1/user`, { headers: { apikey: key, Authorization: `Bearer ${jwt}` } });
        if (!r.ok) return null;
        return await r.json();
      } catch { return null; }
    },
  };
}
