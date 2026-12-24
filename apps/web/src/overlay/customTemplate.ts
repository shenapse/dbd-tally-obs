import template from './customTemplate.html?raw';
import { downloadDataUrl } from './exportPng';

/** The custom overlay template, filled in for one event and a read-only token (or API key). */
export const customTemplateHtml = (origin: string, eventId: string, token: string): string =>
  template.replaceAll('__ORIGIN__', origin).replaceAll('__EVENT_ID__', eventId).replaceAll('__TOKEN__', token);

export function downloadCustomTemplate(eventId: string, token: string): void {
  const url = URL.createObjectURL(new Blob([customTemplateHtml(location.origin, eventId, token)], { type: 'text/html' }));
  downloadDataUrl(url, 'custom-overlay.html');
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}
