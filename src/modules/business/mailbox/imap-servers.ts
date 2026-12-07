import { promises as dns } from 'node:dns';

/**
 * Which IMAP server an address is read on, found from the address alone:
 * the well-known mail services by their domain, a company domain by who
 * receives its mail (MX), then the usual `imap.` and `mail.` names.
 */

/** The services the portal explains (how to make an application password). */
export type MailService = 'gmail' | 'yahoo' | 'icloud' | 'zoho' | 'aol';

export type ImapServer = {
  host: string;
  port: number;
  /** A known service, for its guide; null for a company's own server. */
  service: MailService | null;
  /** The service refuses the account's normal password over IMAP. */
  appPassword: boolean;
};

/** Mail services IMAP cannot read with a password. */
export type Unsupported = 'microsoft' | 'proton';

export type Discovery =
  | { kind: 'servers'; servers: ImapServer[] }
  | { kind: 'unsupported'; service: Unsupported };

export const IMAPS_PORT = 993;
export const STARTTLS_PORT = 143;

const preset = (
  host: string,
  service: MailService,
  appPassword: boolean,
): ImapServer => ({ host, port: IMAPS_PORT, service, appPassword });

const GMAIL = preset('imap.gmail.com', 'gmail', true);
const YAHOO = preset('imap.mail.yahoo.com', 'yahoo', true);
const ICLOUD = preset('imap.mail.me.com', 'icloud', true);
const AOL = preset('imap.aol.com', 'aol', true);

/** Personal addresses of the well-known services. */
function byDomain(domain: string): ImapServer | Unsupported | null {
  if (domain === 'gmail.com' || domain === 'googlemail.com') return GMAIL;
  if (/^(yahoo|ymail|rocketmail)\.[a-z.]+$/.test(domain)) return YAHOO;
  if (['icloud.com', 'me.com', 'mac.com'].includes(domain)) return ICLOUD;
  if (domain === 'aol.com' || domain === 'aol.fr') return AOL;
  if (/^zoho(mail)?\.(com|eu|in|com\.au|jp)$/.test(domain)) {
    const region = domain.split('.').slice(1).join('.');
    return preset(`imap.zoho.${region}`, 'zoho', false);
  }
  if (/^(outlook|hotmail|live|msn|windowslive|passport)\.[a-z.]+$/.test(domain))
    return 'microsoft';
  if (/^(proton\.me|protonmail\.(com|ch)|pm\.me)$/.test(domain))
    return 'proton';
  return null;
}

/** A company domain whose mail a known service receives, by its MX host. */
function byMx(mx: string): ImapServer | Unsupported | null {
  if (/(^|\.)(google\.com|googlemail\.com)$/.test(mx)) return GMAIL;
  if (/\.mail\.protection\.outlook\.com$/.test(mx)) return 'microsoft';
  if (/(^|\.)protonmail\.ch$/.test(mx)) return 'proton';
  // A company on Zoho reads its mail on the « pro » server.
  const zoho = /(^|\.)zoho(mail)?\.(com|eu|in|com\.au|jp)$/.exec(mx);
  if (zoho) return preset(`imappro.zoho.${zoho[3]}`, 'zoho', false);
  if (/(^|\.)mail\.icloud\.com$/.test(mx)) return ICLOUD;
  if (/(^|\.)yahoodns\.net$/.test(mx)) return YAHOO;
  if (/(^|\.)mail\.ovh\.net$/.test(mx)) return server('ssl0.ovh.net');
  if (/(^|\.)hostinger\.com$/.test(mx)) return server('imap.hostinger.com');
  if (/(^|\.)privateemail\.com$/.test(mx))
    return server('mail.privateemail.com');
  if (/(^|\.)secureserver\.net$/.test(mx))
    return server('imap.secureserver.net');
  const ionos = /(^|\.)ionos\.(fr|de|es|it|co\.uk|com)$/.exec(mx);
  if (ionos) return server(`imap.ionos.${ionos[2]}`);
  return null;
}

function server(host: string, port = IMAPS_PORT): ImapServer {
  return { host, port, service: null, appPassword: false };
}

/** The domain of an address, lower-cased; null when it is not one. */
export function domainOf(email: string): string | null {
  const at = email.lastIndexOf('@');
  if (at < 1) return null;
  const domain = email
    .slice(at + 1)
    .trim()
    .toLowerCase();
  return /^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(domain) ? domain : null;
}

/** What the portal can tell before asking the server: no lookup, no network. */
export function knownService(email: string): ImapServer | Unsupported | null {
  const domain = domainOf(email);
  return domain ? byDomain(domain) : null;
}

type ResolveMx = (
  domain: string,
) => Promise<{ exchange: string; priority: number }[]>;

/**
 * The servers to try for an address, most likely first. A company domain
 * with no known MX gets `imap.<domain>` and `mail.<domain>`: the password is
 * only ever sent to a server of the address's own domain, or of the service
 * that receives its mail.
 */
export async function discoverImap(
  email: string,
  resolveMx: ResolveMx = (d) => dns.resolveMx(d),
): Promise<Discovery> {
  const domain = domainOf(email);
  if (!domain) return { kind: 'servers', servers: [] };

  const known = byDomain(domain);
  if (typeof known === 'string') return { kind: 'unsupported', service: known };
  if (known) return { kind: 'servers', servers: [known] };

  for (const mx of await mxHosts(domain, resolveMx)) {
    const hit = byMx(mx);
    if (typeof hit === 'string') return { kind: 'unsupported', service: hit };
    if (hit) return { kind: 'servers', servers: [hit] };
  }
  return {
    kind: 'servers',
    servers: [server(`imap.${domain}`), server(`mail.${domain}`)],
  };
}

/** The hosts that receive a domain's mail, most preferred first; none on failure. */
async function mxHosts(
  domain: string,
  resolveMx: ResolveMx,
): Promise<string[]> {
  return resolveMx(domain)
    .then((r) =>
      [...r]
        .sort((a, b) => a.priority - b.priority)
        .map((m) => m.exchange.toLowerCase().replace(/\.$/, '')),
    )
    .catch(() => [] as string[]);
}

/**
 * Who hosts a company's mail, picked by the business when the address alone
 * does not say: the person rarely knows the IMAP server, but usually knows
 * whether the mail is on Google, Zoho, OVH or a web host.
 */
export const MAIL_HOSTS = [
  'google',
  'microsoft',
  'zoho',
  'ovh',
  'hostinger',
  'namecheap',
  'godaddy',
  'ionos',
  'cpanel',
] as const;
export type MailHost = (typeof MAIL_HOSTS)[number];

/**
 * The servers of the host the business picked. Where a host has regional
 * servers (Zoho, Ionos), the domain's MX says which; the most common otherwise.
 */
export async function serversForHost(
  host: MailHost,
  email: string,
  resolveMx: ResolveMx = (d) => dns.resolveMx(d),
): Promise<Discovery> {
  const domain = domainOf(email);
  if (!domain) return { kind: 'servers', servers: [] };
  const one = (s: ImapServer): Discovery => ({ kind: 'servers', servers: [s] });
  const regional = async (re: RegExp, fallback: string) => {
    for (const mx of await mxHosts(domain, resolveMx)) {
      const m = re.exec(mx);
      if (m) return m[m.length - 1];
    }
    return fallback;
  };
  switch (host) {
    case 'google':
      return one(GMAIL);
    case 'microsoft':
      return { kind: 'unsupported', service: 'microsoft' };
    case 'zoho':
      return one(
        preset(
          `imappro.zoho.${await regional(/(^|\.)zoho(mail)?\.(com|eu|in|com\.au|jp)$/, 'com')}`,
          'zoho',
          false,
        ),
      );
    case 'ovh':
      return one(server('ssl0.ovh.net'));
    case 'hostinger':
      return one(server('imap.hostinger.com'));
    case 'namecheap':
      return one(server('mail.privateemail.com'));
    case 'godaddy':
      return one(server('imap.secureserver.net'));
    case 'ionos':
      return one(
        server(
          `imap.ionos.${await regional(/(^|\.)ionos\.(fr|de|es|it|co\.uk|com)$/, 'fr')}`,
        ),
      );
    case 'cpanel':
      // cPanel and Plesk hosts serve the domain's mail on its own name.
      return {
        kind: 'servers',
        servers: [server(`mail.${domain}`), server(`imap.${domain}`)],
      };
  }
}

/** A host typed in « Autre serveur »: a name, not a URL or an address with a path. */
export function cleanHost(raw: string): string | null {
  const host = raw.trim().toLowerCase().replace(/\.$/, '');
  if (host.length > 253) return null;
  return /^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(host) ? host : null;
}
