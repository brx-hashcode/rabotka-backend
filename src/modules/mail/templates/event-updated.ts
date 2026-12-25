import { recurrenceLabel } from '../../../common/utils/recurrence-label.util';
import { visioHtml, type EventEmailParams } from './event-created';
import { emailButton, escapeHtml } from './layout';

function formatDate(iso: string): string {
  const d = new Date(iso);
  return d.toLocaleDateString('fr-FR', {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  });
}

function formatTime(iso: string): string {
  const d = new Date(iso);
  return d.toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' });
}

export function eventUpdatedEmail({
  name,
  title,
  startDate,
  endDate,
  description,
  location,
  googleCalendarUrl,
  recurrence,
  visioUrl,
  visioInAdmin,
}: EventEmailParams): string {
  const date = formatDate(startDate);
  const start = formatTime(startDate);
  const end = formatTime(endDate);
  const repeats = recurrenceLabel(recurrence);

  return `
    <p>Bonjour <strong>${escapeHtml(name)}</strong>,</p>
    <p>Cet événement a été modifié.</p>

    <p><strong>${escapeHtml(title)}</strong></p>
    <p><strong>Date :</strong> ${escapeHtml(date)}</p>
    <p><strong>Horaire :</strong> ${escapeHtml(start)} – ${escapeHtml(end)}</p>
    ${repeats ? `<p><strong>Répétition :</strong> ${escapeHtml(repeats)}</p>` : ''}
    ${location ? `<p><strong>Lieu :</strong> ${escapeHtml(location)}</p>` : ''}
    ${visioHtml(visioUrl, visioInAdmin)}
    ${description ? `<p><strong>Description :</strong> ${escapeHtml(description)}</p>` : ''}

    ${googleCalendarUrl ? emailButton(googleCalendarUrl, 'Mettre à jour dans Google Calendar') : ''}

    
    <p>L'équipe Rabotka</p>
  `;
}
