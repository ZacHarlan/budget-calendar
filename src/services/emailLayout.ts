/**
 * The shape every email the app sends takes: headed sections of bullet
 * points, each bullet with an optional grey line under it and optional
 * sub-bullets. Rendered twice — plain text and HTML — from the same content,
 * so the two never say different things.
 *
 * Everything put in is bank-supplied or user-supplied text: the HTML is
 * always escaped here, never by the caller.
 */

export interface EmailItem {
  main: string;
  sub?: string;
  children?: string[];
}

export interface EmailSection {
  title: string;
  items: EmailItem[];
}

const escapeHtml = (text: string): string =>
  text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');

const FONT = 'system-ui,sans-serif';

export function renderEmailBody(sections: EmailSection[], footer: { appUrl: string; note: string }): { text: string; html: string } {
  const text: string[] = [];
  const html: string[] = [];
  for (const section of sections) {
    if (section.items.length === 0) continue;
    text.push('', section.title.toUpperCase());
    html.push(`<h2 style="font:600 15px ${FONT};margin:20px 0 6px;color:#0f172a">${escapeHtml(section.title)}</h2>`);
    html.push(`<ul style="margin:0 0 8px;padding-left:20px">`);
    for (const item of section.items) {
      text.push(`• ${item.main}`);
      if (item.sub) text.push(`  ${item.sub}`);
      for (const child of item.children ?? []) text.push(`  – ${child}`);
      const sub = item.sub ? `<br><span style="color:#64748b;font-size:13px">${escapeHtml(item.sub)}</span>` : '';
      const children = item.children?.length
        ? `<ul style="margin:4px 0 0;padding-left:18px;color:#334155;font-size:13px">${item.children.map((child) => `<li>${escapeHtml(child)}</li>`).join('')}</ul>`
        : '';
      html.push(`<li style="font:14px/1.45 ${FONT};margin:0 0 6px;color:#1e293b">${escapeHtml(item.main)}${sub}${children}</li>`);
    }
    html.push('</ul>');
  }
  text.push('', `Open Budget Calendar: ${footer.appUrl}`, '', footer.note);
  html.push(
    `<p style="font:13px ${FONT};margin:20px 0 0"><a href="${escapeHtml(footer.appUrl)}" style="color:#4f46e5">Open Budget Calendar</a></p>`,
    `<p style="font:12px ${FONT};color:#94a3b8;margin:12px 0 0">${escapeHtml(footer.note)}</p>`,
  );
  return { text: text.join('\n').trim(), html: `<div style="max-width:560px">${html.join('\n')}</div>` };
}
