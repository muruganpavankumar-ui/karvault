// Sends due-date reminder emails 7 days before, 1 day before, and on the due date.
// Triggered daily by pg_cron (see migration). Needs secrets:
//   RESEND_API_KEY  - from resend.com (free tier)
//   REMINDER_FROM   - sender, e.g. "Karvault <reminders@karvault.online>"
import { createClient } from "jsr:@supabase/supabase-js@2";

const LABELS: Record<string, string> = {
  nct: "NCT", tax: "Motor tax", insurance: "Insurance", service: "Service",
};

Deno.serve(async (req) => {
  const secret = Deno.env.get("REMINDER_CRON_SECRET");
  if (secret && req.headers.get("x-cron-secret") !== secret)
    return new Response("unauthorized", { status: 401 });

  const supabase = createClient(
    Deno.env.get("SUPABASE_URL")!,
    Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
  );
  const today = new Date(); today.setUTCHours(0, 0, 0, 0);
  const targets = [7, 1, 0].map((d) => {
    const t = new Date(today); t.setUTCDate(t.getUTCDate() + d);
    return { days: d, date: t.toISOString().slice(0, 10) };
  });

  let sent = 0; const debug: any[] = [];
  // Custom reminder dates chosen by the user
  {
    const todayStr = today.toISOString().slice(0, 10);
    const { data: rows, error: qerr } = await supabase
      .from("car_dates")
      .select("id, owner_id, kind, due_date, reminder_date, cars(make, model, reg)")
      .eq("reminder_date", todayStr);
    debug.push({ reminder_date: todayStr, count: rows?.length ?? null, error: qerr?.message ?? null });
    for (const row of rows ?? []) {
      const { data: already } = await supabase.from("reminder_log")
        .select("id").eq("car_date_id", row.id).eq("days_before", -1)
        .eq("due_date", row.due_date).maybeSingle();
      if (already) continue;
      const { data: user } = await supabase.auth.admin.getUserById(row.owner_id);
      const email = user?.user?.email;
      if (!email) continue;
      const car = row.cars as any;
      const carName = [car?.make, car?.model].filter(Boolean).join(" ") || "your car";
      const label = LABELS[row.kind] ?? row.kind;
      const subject = `KarVault reminder: ${label} due ${row.due_date}`;
      const html = `<p>Hi,</p><p>This is your reminder for the <strong>${label}</strong> on your ${carName}` +
        `${car?.reg ? ` (${car.reg})` : ""}, due <strong>${row.due_date}</strong>.</p>` +
        `<p>Open KarVault to check your dates and documents: https://karvault.online</p>`;
      const res = await fetch("https://api.resend.com/emails", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${Deno.env.get("RESEND_API_KEY")}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          from: Deno.env.get("REMINDER_FROM") ?? "Karvault <reminders@karvault.online>",
          to: [email], subject, html,
        }),
      });
      debug.push({ kind: row.kind, reminder_date: todayStr, status: res.status });
      if (res.ok) {
        await supabase.from("reminder_log").insert({
          car_date_id: row.id, owner_id: row.owner_id, days_before: -1, due_date: row.due_date,
        });
        sent++;
      }
    }
  }
  for (const { days, date } of targets) {
    const { data: rows, error: qerr } = await supabase
      .from("car_dates")
      .select("id, owner_id, kind, due_date, cars(make, model, reg)")
      .eq("due_date", date);
    debug.push({ date, count: rows?.length ?? null, error: qerr?.message ?? null });
    for (const row of rows ?? []) {
      const { data: already } = await supabase.from("reminder_log")
        .select("id").eq("car_date_id", row.id).eq("days_before", days)
        .eq("due_date", date).maybeSingle();
      if (already) continue;
      const { data: user } = await supabase.auth.admin.getUserById(row.owner_id);
      const email = user?.user?.email;
      if (!email) continue;
      const car = row.cars as any;
      const carName = [car?.make, car?.model].filter(Boolean).join(" ") || "your car";
      const when = days === 0 ? "is due today" : days === 1 ? "is due tomorrow" : "is due in 7 days";
      const subject = `Karvault: ${LABELS[row.kind] ?? row.kind} ${when} (${date})`;
      const html = `<p>Hi,</p><p>The <strong>${LABELS[row.kind] ?? row.kind}</strong> for your ${carName}` +
        `${car?.reg ? ` (${car.reg})` : ""} <strong>${when}</strong> — ${date}.</p>` +
        `<p>Open Karvault to check your dates and documents.</p>`;
      const res = await fetch("https://api.resend.com/emails", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${Deno.env.get("RESEND_API_KEY")}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          from: Deno.env.get("REMINDER_FROM") ?? "Karvault <reminders@karvault.online>",
          to: [email], subject, html,
        }),
      });
      debug.push({ kind: row.kind, date, status: res.status, body: (await res.clone().text()).slice(0,200) });
      if (res.ok) {
        await supabase.from("reminder_log").insert({
          car_date_id: row.id, owner_id: row.owner_id, days_before: days, due_date: date,
        });
        sent++;
      }
    }
  }
  return Response.json({ sent, debug });
});
// deploy trigger
