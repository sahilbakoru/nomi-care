// Slack incoming-webhook alert. MOCK log line when SLACK_WEBHOOK_URL is absent.
import { config } from '../config.js';

export async function sendSlackAlert({ text } = {}) {
  const body = String(text || '').trim() || '(empty alert)';

  if (!config.notify.slackWebhookUrl) {
    console.log(`\n[SLACK MOCK] ${body}\n`);
    return { ok: true, mock: true, id: `MOCK_SLACK_${Date.now()}` };
  }

  try {
    const res = await fetch(config.notify.slackWebhookUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: body }),
    });

    if (!res.ok) {
      const detail = await res.text().catch(() => '');
      console.error('[slack] webhook error:', res.status, detail.slice(0, 200));
      return { ok: false, mock: false, error: `Slack webhook error ${res.status}` };
    }

    console.log('[SLACK SENT]');
    return { ok: true, mock: false, id: `SLACK_${Date.now()}` };
  } catch (err) {
    console.error('[slack] error:', err.message);
    return { ok: false, mock: false, error: err.message };
  }
}
