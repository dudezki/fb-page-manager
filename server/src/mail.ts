import nodemailer from "nodemailer";
import { config } from "./config.js";

export class MailNotConfigured extends Error {}

let transport: ReturnType<typeof nodemailer.createTransport> | null = null;

function getTransport() {
  if (!config.mail.user || !config.mail.appPassword) {
    throw new MailNotConfigured("Email is not set up. Add GMAIL_USER and GMAIL_APP_PASSWORD to the Vercel project.");
  }
  transport ??= nodemailer.createTransport({
    host: "smtp.gmail.com",
    port: 465,
    secure: true,
    auth: { user: config.mail.user, pass: config.mail.appPassword },
  });
  return transport;
}

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

export function linkEmail(kind: "invite" | "reset", opts: { to: string; name: string; inviter?: string; link: string; hours: number }) {
  const subject = kind === "invite" ? "You're invited to Page Manager" : "Reset your Page Manager password";
  const lead =
    kind === "invite"
      ? `${opts.inviter ? `${opts.inviter} invited you` : "You've been invited"} to Page Manager, the tool for preparing videos and captions for our Facebook Pages.`
      : "Someone asked to reset the password for your Page Manager account. If it wasn't you, ignore this email.";
  const action = kind === "invite" ? "Set your password" : "Choose a new password";
  const text = `Hi ${opts.name || "there"},\n\n${lead}\n\n${action}: ${opts.link}\n\nThis link works once and expires in ${opts.hours} hours.\n`;
  const html = `<div style="font-family:system-ui,sans-serif;font-size:15px;line-height:1.5;color:#1a1d21;max-width:520px">
<p>Hi ${esc(opts.name || "there")},</p><p>${esc(lead)}</p>
<p><a href="${esc(opts.link)}" style="display:inline-block;background:#2f6fd6;color:#fff;padding:10px 16px;border-radius:6px;text-decoration:none">${action}</a></p>
<p style="color:#5b636e;font-size:13px">This link works once and expires in ${opts.hours} hours.<br>If the button doesn't work, paste this into your browser:<br>${esc(opts.link)}</p></div>`;
  return { to: opts.to, subject, text, html };
}

/** To the super admin. The name, address and Pages are a stranger's words, so they are escaped and never form the subject. */
export function accessRequestEmail(opts: { to: string; name: string; email: string; pages: string; link: string }) {
  const rows = [`Name: ${opts.name}`, `Email: ${opts.email}`, ...(opts.pages ? [`Pages: ${opts.pages}`] : [])];
  const text = `Someone asked for access to Page Manager.\n\n${rows.join("\n")}\n\nApprove or decline: ${opts.link}\n`;
  const html = `<div style="font-family:system-ui,sans-serif;font-size:15px;line-height:1.5;color:#1a1d21;max-width:520px">
<p>Someone asked for access to Page Manager.</p><p style="white-space:pre-line">${rows.map(esc).join("<br>")}</p>
<p><a href="${esc(opts.link)}" style="display:inline-block;background:#2f6fd6;color:#fff;padding:10px 16px;border-radius:6px;text-decoration:none">See the request</a></p></div>`;
  return { to: opts.to, subject: "New access request for Page Manager", text, html };
}

export async function sendMail(msg: { to: string; subject: string; text: string; html: string }) {
  await getTransport().sendMail({ from: `Page Manager <${config.mail.user}>`, ...msg });
}

export const mailConfigured = () => !!(config.mail.user && config.mail.appPassword);
