# Reminders

[← Back to README](../README.md)

In **Journal**, tap the bell, set the time and repeat (daily, weekdays, weekly, monthly, yearly).

Each reminder keeps the **time zone of the device it was set on**: 09:00 in Dhaka comes at 09:00 Dhaka time, whatever the server's clock is.

## Notifications (each device)

**⋯ Settings → Reminders → Notifications on this device → Turn on**, and allow notifications. A test arrives right away. From then on reminders show up even when mimnotes is closed.

- **Android, Windows, Mac, Linux**: in the browser or the installed app.
- **iPhone / iPad** (iOS 16.4+): add mimnotes to the Home Screen first, open it from there, then turn notifications on.
- A notification is sent at most an hour late (for example after the server was down).
- Signing out of a device stops its notifications.

## Email

1. Make a free account at [resend.com](https://resend.com) (100 emails a day).
2. In Resend: **API Keys → Create API key** (Sending access). Copy the key (`re_…`).
3. In mimnotes: **⋯ Settings → Reminders → Email reminders → Set up**: paste the key, enter your email, **Send test email**, **Save**.
4. Tick **Email me too** on a reminder.

Until you add your own domain in Resend, keep the sender as `onboarding@resend.dev`; Resend then only delivers to the address you signed up with. The key is kept in `data/email.json` on the server, not in the backups.
