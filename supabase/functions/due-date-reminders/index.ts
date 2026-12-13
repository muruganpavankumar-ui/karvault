// Sends due-date reminder emails: custom reminder date, plus 7 days before,
// 1 day before, and on the due date. All items for one user on one day are
// combined into a single email. Triggered daily by pg_cron.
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
  const todayStr = today.toISOString().slice(0, 10);

  // Collect every reminder item due to fire today, per owner.
  type Item = { row: any; daysBefore: number; line: string };
  const byOwner = new Map<string, Item[]>();
  const debug: any[] = [];

  async function collect(rows: any[] | null, daysBefore: number, lineFor: (row: any) => string) {
    for (const row of rows ?? []) {
      const { data: already } = await supabase.from("reminder_log")
        .select("id").eq("car_date_id", row.id).eq("days_before", daysBefore)
        .eq("due_date", row.due_date).maybeSingle();
      if (already) continue;
      const list = byOwner.get(row.owner_id) ?? [];
      list.push({ row, daysBefore, line: lineFor(row) });
      byOwner.set(row.owner_id, list);
    }
  }

  const carText = (row: any) => {
    const car = row.cars as any;
    const name = [car?.make, car?.model].filter(Boolean).join(" ") || "your car";
    return `${name}${car?.reg ? ` (${car.reg})` : ""}`;
  };

  // Custom reminder dates chosen by the user
  {
    const { data: rows, error } = await supabase.from("car_dates")
      .select("id, owner_id, kind, due_date, reminder_date, cars(make, model, reg)")
      .eq("reminder_date", todayStr);
    debug.push({ reminder_date: todayStr, count: rows?.length ?? null, error: error?.message ?? null });
    await collect(rows, -1, (row) =>
      `<strong>${LABELS[row.kind] ?? row.kind}</strong> for your ${carText(row)} — due <strong>${row.due_date}</strong> (your reminder)`);
  }

  // 7 days before, 1 day before, on the due date
  for (const days of [7, 1, 0]) {
    const t = new Date(today); t.setUTCDate(t.getUTCDate() + days);
    const date = t.toISOString().slice(0, 10);
    const { data: rows, error } = await supabase.from("car_dates")
      .select("id, owner_id, kind, due_date, cars(make, model, reg)")
      .eq("due_date", date);
    debug.push({ date, count: rows?.length ?? null, error: error?.message ?? null });
    const when = days === 0 ? "is due today" : days === 1 ? "is due tomorrow" : "is due in 7 days";
    await collect(rows, days, (row) =>
      `<strong>${LABELS[row.kind] ?? row.kind}</strong> for your ${carText(row)} <strong>${when}</strong> — ${date}`);
  }

  // One email per user containing all their items.
  let sent = 0;
  for (const [ownerId, items] of byOwner) {
    const { data: user } = await supabase.auth.admin.getUserById(ownerId);
    const email = user?.user?.email;
    if (!email) continue;
    const subject = items.length === 1
      ? `KarVault reminder: ${(LABELS[items[0].row.kind] ?? items[0].row.kind)} due ${items[0].row.due_date}`
      : `KarVault reminders: ${items.length} car dates need attention`;
    const html = `<p>Hi,</p><p>Here are your KarVault reminders:</p><ul>` +
      items.map((i) => `<li>${i.line}</li>`).join("") +
      `</ul><p>Open KarVault to check your dates and documents: https://karvault.online</p>`;
    const res = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${Deno.env.get("RESEND_API_KEY")}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        from: Deno.env.get("REMINDER_FROM") ?? "KarVault <reminders@karvault.online>",
        to: [email], subject, html,
      }),
    });
    debug.push({ owner: ownerId, items: items.length, status: res.status });
    if (res.ok) {
      for (const i of items) {
        await supabase.from("reminder_log").insert({
          car_date_id: i.row.id, owner_id: ownerId,
          days_before: i.daysBefore, due_date: i.row.due_date,
        });
      }
      sent++;
    }
  }
  return Response.json({ sent, debug });
});
