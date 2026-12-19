-- My Artiste Page: paid accounts.
-- Paste this whole file into Supabase > SQL Editor > New query, then press Run. Running it again is safe.

-- One row per paying artist (or podcaster).
create table if not exists public.accounts (
  id                    uuid primary key default gen_random_uuid(),
  user_id               uuid unique references auth.users (id) on delete set null,
  email                 text not null unique,
  full_name             text,
  artist_name           text,
  slug                  text unique,
  plan                  text not null check (plan in ('monthly', 'yearly')),
  -- active: paid up. past_due: a renewal failed, page still live during the grace period.
  -- locked: grace period over or plan ended, page shows "coming back soon" and the dashboard is locked.
  status                text not null default 'active' check (status in ('active', 'past_due', 'locked')),
  paid_until            timestamptz,
  grace_until           timestamptz,
  reminders_sent        int not null default 0,
  last_reminder_at      timestamptz,
  cancel_at_period_end  boolean not null default false,
  paystack_customer     text,
  subscription_code     text,
  subscription_token    text,
  spotify_url           text,
  spotify_type          text check (spotify_type in ('artist', 'show')),
  spotify_id            text,
  spotify_name          text,
  spotify_image         text,
  onboarded             boolean not null default false,
  created_at            timestamptz not null default now(),
  updated_at            timestamptz not null default now()
);

create index if not exists accounts_status_idx on public.accounts (status);
create index if not exists accounts_subscription_idx on public.accounts (subscription_code);

-- Every subscription payment Paystack confirms. The reference makes each payment count only once,
-- even when Paystack sends the same news twice.
create table if not exists public.payments (
  reference   text primary key,
  account_id  uuid references public.accounts (id) on delete set null,
  email       text not null,
  plan        text,
  amount      bigint not null,
  currency    text not null,
  paid_at     timestamptz not null,
  created_at  timestamptz not null default now()
);

create or replace function public.touch_updated_at() returns trigger language plpgsql as $$
begin new.updated_at = now(); return new; end $$;

drop trigger if exists accounts_touch on public.accounts;
create trigger accounts_touch before update on public.accounts
  for each row execute function public.touch_updated_at();

-- Safety: the website's server (with the secret service key) does all writing.
-- A signed-in artist can only read their own account row, nothing else.
alter table public.accounts enable row level security;
alter table public.payments enable row level security;

drop policy if exists "artists read their own account" on public.accounts;
create policy "artists read their own account" on public.accounts
  for select to authenticated using (user_id = auth.uid());

drop policy if exists "artists read their own payments" on public.payments;
create policy "artists read their own payments" on public.payments
  for select to authenticated using (
    account_id in (select id from public.accounts where user_id = auth.uid())
  );

-- ---------------------------------------------------------------------------------------------
-- Live artist pages (added 30 Nov 2026). Safe to run again on a database that already has the tables above.

alter table public.accounts add column if not exists currency text;          -- NGN or USD: what their plan is charged in
alter table public.accounts add column if not exists country text;           -- two letters, for example NG
alter table public.accounts add column if not exists custom_domain text unique; -- their own .com, once connected
alter table public.accounts add column if not exists free_until timestamptz;   -- first month free: no plan charge before this date
alter table public.accounts add column if not exists free_key text;           -- the email with +tags and Gmail dots taken out: one free month per person (pen test 2, 18 Dec)
create index if not exists accounts_free_key_idx on public.accounts (free_key);

-- Each artist's page settings. draft = what they're editing, live = what fans see.
create table if not exists public.pages (
  account_id    uuid primary key references public.accounts (id) on delete cascade,
  draft         jsonb not null,
  live          jsonb,
  published_at  timestamptz,
  updated_at    timestamptz not null default now()
);

-- Mailing list sign-ups from each artist's page (this replaces Netlify Forms).
create table if not exists public.fans (
  id          bigint generated always as identity primary key,
  account_id  uuid not null references public.accounts (id) on delete cascade,
  email       text not null,
  source      text,
  created_at  timestamptz not null default now(),
  unique (account_id, email)
);
create index if not exists fans_account_idx on public.fans (account_id, created_at desc);

-- Photos the artist uploaded. The picture itself is in Cloudflare R2; this is the list.
create table if not exists public.photos (
  key         text primary key,
  account_id  uuid not null references public.accounts (id) on delete cascade,
  bytes       int not null,
  created_at  timestamptz not null default now()
);
create index if not exists photos_account_idx on public.photos (account_id);

alter table public.pages enable row level security;
alter table public.fans enable row level security;
alter table public.photos enable row level security;

drop policy if exists "artists read their own page" on public.pages;
create policy "artists read their own page" on public.pages
  for select to authenticated using (account_id in (select id from public.accounts where user_id = auth.uid()));
drop policy if exists "artists read their own fans" on public.fans;
create policy "artists read their own fans" on public.fans
  for select to authenticated using (account_id in (select id from public.accounts where user_id = auth.uid()));
drop policy if exists "artists read their own photos" on public.photos;
create policy "artists read their own photos" on public.photos
  for select to authenticated using (account_id in (select id from public.accounts where user_id = auth.uid()));

-- ---------------------------------------------------------------------------------------------
-- Donations and payouts (added 30 Nov 2026). Each artist's bank is a Paystack subaccount, so
-- Paystack pays artists directly and we never hold their money.
alter table public.accounts add column if not exists payout_subaccount text;
alter table public.accounts add column if not exists payout_bank text;
alter table public.accounts add column if not exists payout_bank_code text;
alter table public.accounts add column if not exists payout_account_name text;
alter table public.accounts add column if not exists payout_account_last4 text;
alter table public.accounts add column if not exists payout_schedule text check (payout_schedule in ('daily', 'weekly'));

-- Every donation (and later, merch order) an artist receives. The reference makes each count once.
create table if not exists public.earnings (
  reference   text primary key,
  account_id  uuid not null references public.accounts (id) on delete cascade,
  kind        text not null check (kind in ('donation', 'order')),
  amount      bigint not null,   -- what the fan paid, in kobo or cents
  fee         bigint not null default 0,
  net         bigint not null,   -- what the artist receives
  currency    text not null,
  fan_email   text,
  fan_name    text,
  paid_at     timestamptz not null,
  created_at  timestamptz not null default now()
);
create index if not exists earnings_account_idx on public.earnings (account_id, paid_at desc);
alter table public.earnings enable row level security;
drop policy if exists "artists read their own earnings" on public.earnings;
create policy "artists read their own earnings" on public.earnings
  for select to authenticated using (account_id in (select id from public.accounts where user_id = auth.uid()));

-- ---------------------------------------------------------------------------------------------
-- Booking requests from each artist's page (added 30 Nov 2026; replaces Netlify Forms).
create table if not exists public.bookings (
  id          bigint generated always as identity primary key,
  account_id  uuid not null references public.accounts (id) on delete cascade,
  kind        text not null default 'Booking',
  name        text not null,
  email       text not null,
  event_date  text,
  venue       text,
  message     text not null,
  status      text not null default 'New' check (status in ('New', 'Replied')),
  created_at  timestamptz not null default now()
);
create index if not exists bookings_account_idx on public.bookings (account_id, created_at desc);
alter table public.bookings enable row level security;
drop policy if exists "artists read their own bookings" on public.bookings;
create policy "artists read their own bookings" on public.bookings
  for select to authenticated using (account_id in (select id from public.accounts where user_id = auth.uid()));

-- ---------------------------------------------------------------------------------------------
-- Merch orders (added 3 Dec 2026, see worker/shop.js). A fan's whole cart is one order. It is saved as
-- 'pending' when Paystack opens and becomes 'paid' once Paystack confirms it; the money goes straight
-- to the artist's Paystack subaccount. Amounts are in kobo (or cents).
create table if not exists public.orders (
  id            text primary key,              -- MAP-XXXXXX, the number the fan sees
  reference     text not null unique,          -- the Paystack reference
  account_id    uuid not null references public.accounts (id) on delete cascade,
  status        text not null default 'pending' check (status in ('pending', 'paid', 'failed')),
  items         jsonb not null,                -- [{ id, name, option, qty, price }]
  delivery      jsonb,                         -- { id, name, price, pickup }
  subtotal      bigint not null,
  delivery_fee  bigint not null default 0,
  total         bigint not null,
  currency      text not null,
  fan_name      text,
  fan_email     text,
  fan_phone     text,
  address       text,
  note          text,
  paid_at       timestamptz,
  ship          jsonb,                         -- how the artist sent it (courier, rider or pickup)
  sent_at       timestamptz,
  got_at        timestamptz,                   -- the fan tapped "I got it"
  report        jsonb,                         -- a problem the fan reported, and the artist's proof
  created_at    timestamptz not null default now()
);
create index if not exists orders_account_idx on public.orders (account_id, created_at desc);
alter table public.orders enable row level security;
drop policy if exists "artists read their own orders" on public.orders;
create policy "artists read their own orders" on public.orders
  for select to authenticated using (account_id in (select id from public.accounts where user_id = auth.uid()));

-- Pay after the artist accepts (Joshua, 17 Dec 2026, see worker/shop.js). A fan's order starts as 'requested' (nothing
-- paid). The artist accepts it within 24 hours ('accepted') or declines it ('declined'). The fan then pays within 24
-- hours ('paid'), or cancels first ('cancelled'). Orders nobody answered or paid in time become 'expired'. Declining
-- or cancelling before paying needs no refund. Safe to run again.
alter table public.orders drop constraint if exists orders_status_check;
alter table public.orders add constraint orders_status_check
  check (status in ('requested', 'accepted', 'pending', 'paid', 'failed', 'declined', 'cancelled', 'expired'));
alter table public.orders add column if not exists fan_key     text;         -- the secret in the fan's "pay now" link
alter table public.orders add column if not exists fan_photos  jsonb;        -- photos the fan added to a problem report (/media/... links)
alter table public.orders add column if not exists answer_by   timestamptz;  -- the artist must accept or decline by then
alter table public.orders add column if not exists reminded_at timestamptz;  -- the artist was reminded a few hours before answer_by
alter table public.orders add column if not exists accepted_at timestamptz;
alter table public.orders add column if not exists pay_by      timestamptz;  -- the fan must pay by then
alter table public.orders add column if not exists plan        text;         -- how the artist said they'll send it
alter table public.orders add column if not exists pay_mode    text;         -- 'paystack', or 'link' (the artist's own PayPal/Stripe)
alter table public.orders add column if not exists pay_link    text;
alter table public.orders add column if not exists closed      jsonb;        -- who declined or cancelled it, why and when
create index if not exists orders_due_idx on public.orders (status, answer_by, pay_by);

-- Stores are checked before fans can order (17 Dec 2026): 'waiting', 'approved' or 'rejected'. Merch money goes to
-- its own Paystack subaccount on the same bank, paid out weekly; a problem report freezes it until it's sorted.
alter table public.accounts add column if not exists store_status     text;
alter table public.accounts add column if not exists merch_subaccount text;
alter table public.accounts add column if not exists merch_frozen     boolean not null default false;
-- the one-time store check form (name as on the bank account, phone, city, ways of sending) and the owner's reason for a "no" (18 Dec 2026)
alter table public.accounts add column if not exists store_apply      jsonb;
alter table public.accounts add column if not exists store_reason     text;
-- stores that were already selling before the check started stay open
update public.accounts set store_status = 'approved'
  where store_status is null and id in (select account_id from public.pages
    where jsonb_typeof(live -> 'shop' -> 'products') = 'array' and jsonb_array_length(live -> 'shop' -> 'products') > 0);

-- ---------------------------------------------------------------------------------------------
-- Domains bought in the dashboard (added 5 Dec 2026, see worker/domains.js). The artist pays us on Paystack
-- first; then we buy the name from Cloudflare Registrar and point it at their page. Amounts in kobo (or cents).
create table if not exists public.domains (
  id                  bigint generated always as identity primary key,
  account_id          uuid not null references public.accounts (id) on delete cascade,
  domain              text not null,
  status              text not null default 'pending' check (status in ('pending', 'buying', 'registering', 'connecting', 'live', 'failed', 'ended')),
  reference           text unique,          -- the first Paystack payment
  price               bigint not null,      -- what we keep each year
  amount              bigint not null,      -- price + Paystack's fee, what the artist pays
  currency            text not null,
  email               text,                 -- the email the card was charged under
  authorization_code  text,                 -- Paystack's saved card, for next year's charge
  paid_at             timestamptz,
  expires_at          timestamptz,
  renew               boolean not null default true,
  renewed_until       timestamptz,
  renew_failed_at     timestamptz,
  renew_tries         int not null default 0,
  last_renewal_ref    text,
  zone_id             text,
  error               text,
  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now()
);
create index if not exists domains_account_idx on public.domains (account_id, created_at desc);
create index if not exists domains_status_idx on public.domains (status);
alter table public.domains enable row level security;
-- no "read their own" rule: the card code stays server-side; the dashboard asks the server instead

-- ---------------------------------------------------------------------------------------------
-- Private beta (added 15 Dec 2026, see worker/beta.js). Artists who join through the invite link have beta = true:
-- free until the owner ends the beta at myartist.page/beta, then they move onto the normal free month.
alter table public.accounts add column if not exists beta boolean not null default false;
create index if not exists accounts_beta_idx on public.accounts (beta) where beta;

-- Small site-wide settings the owner changes from the website (the beta's on/off switch and invite link).
create table if not exists public.settings (
  key         text primary key,
  value       jsonb not null,
  updated_at  timestamptz not null default now()
);
alter table public.settings enable row level security;   -- no policies: only the website's server reads or writes it

-- ---------------------------------------------------------------------------------------------
-- Renewal heads-up email (added 17 Dec 2026, see dailyCheck in worker/billing.js).
-- next_charge_at: the day Paystack will next charge their card (Paystack tells us; the daily check asks if unknown).
-- renew_notice: which heads-up was already sent, for example "2027-01-15:3", so each one goes out once.
alter table public.accounts add column if not exists next_charge_at timestamptz;
alter table public.accounts add column if not exists renew_notice text;

-- ---------------------------------------------------------------------------------------------
-- Owner opens an artist's dashboard (added 17 Dec 2026, see worker/owner.js).
-- page_versions: a copy of the page each time it's published, so the owner can put an earlier one back.
-- owner_log: what the owner changed while editing as an artist.
create table if not exists public.page_versions (
  id          uuid primary key default gen_random_uuid(),
  account_id  uuid not null references public.accounts (id) on delete cascade,
  live        jsonb not null,
  by_owner    boolean not null default false,
  note        text,
  created_at  timestamptz not null default now()
);
create index if not exists page_versions_account_idx on public.page_versions (account_id, created_at desc);
alter table public.page_versions enable row level security;   -- no policies: only the website's server reads or writes it

create table if not exists public.owner_log (
  id          bigint generated always as identity primary key,
  account_id  uuid not null references public.accounts (id) on delete cascade,
  action      text not null,
  created_at  timestamptz not null default now()
);
create index if not exists owner_log_account_idx on public.owner_log (account_id, created_at desc);
alter table public.owner_log enable row level security;

-- Security 18 Dec 2026: the page address asked for at a free sign-up waits here until the email is proven
-- (first sign-in), so nobody can grab names with emails that aren't theirs.
alter table public.accounts add column if not exists want_slug text;

-- Terms of Service (19 Dec 2026): every "I agree" (ticked at sign-up, or "I agree to the new terms" in the dashboard)
-- with the version, where, when, IP and browser. Kept when an account is deleted (account_id is emptied), as proof.
create table if not exists public.terms_acceptances (
  id           bigint generated always as identity primary key,
  email        text not null,
  account_id   uuid references public.accounts (id) on delete set null,
  version      text not null,
  place        text not null,
  ip           text,
  user_agent   text,
  accepted_at  timestamptz not null default now()
);
create index if not exists terms_acceptances_email_idx on public.terms_acceptances (email, version);
alter table public.terms_acceptances enable row level security;   -- no policies: only the website's server reads or writes it

-- 30-day heads-up before a domain renewal charge (domains.js, 19 Dec 2026): the expiry date it was sent for
alter table public.domains add column if not exists renew_notice text;

-- Terms v2 review round 2 (19 Dec 2026): deleting an account KEEPS its merch orders and donations (without the
-- account), so the records the Terms promise to keep for disputes, chargebacks and tax are still there.
alter table public.orders alter column account_id drop not null;
alter table public.orders drop constraint if exists orders_account_id_fkey;
alter table public.orders add constraint orders_account_id_fkey foreign key (account_id) references public.accounts (id) on delete set null;
alter table public.earnings alter column account_id drop not null;
alter table public.earnings drop constraint if exists earnings_account_id_fkey;
alter table public.earnings add constraint earnings_account_id_fkey foreign key (account_id) references public.accounts (id) on delete set null;

-- Mailing lists (Terms v2 review round 2): what the fan agreed to and when, and a secret for their "Leave this list" link
alter table public.fans add column if not exists consent   jsonb;  -- { text, page, at }
alter table public.fans add column if not exists leave_key text;
