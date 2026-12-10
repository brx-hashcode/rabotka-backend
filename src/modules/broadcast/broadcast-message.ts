/**
 * A broadcast as WhatsApp shows it when it may show it whole: inside the 24 h
 * window, or once someone tapped « Lire le message » on the invitation.
 * The admin's words as written — the title in bold, the paragraphs kept — and
 * the link as a button (a bare URL does not open WhatsApp's in-app browser).
 */
export function broadcastWhatsAppMessage(broadcast: {
  title: string;
  body: string;
  link: string | null;
}): { body: string; buttonText: string; path: string } {
  return {
    body: `*${broadcast.title.trim()}*\n\n${broadcast.body.trim()}`,
    buttonText: 'Ouvrir Rabotka',
    path: broadcast.link?.replace(/^\/+/, '') || 'home',
  };
}

/** How long after it was sent « Lire le message » still finds a broadcast. */
export const BROADCAST_READ_DAYS = 30;
