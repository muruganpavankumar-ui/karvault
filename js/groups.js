/* KarVault groups: membership, invite links, join approval,
   group cars and group management. */
import { carLabel } from "./cars.js?v=202612181930";
import { $, avatar, carRotationReady, data, esc, fmtDate, mainMsg, me, nameOf, pendingJoinCode, refresh, renderAll, sb, setPendingJoinCode, showView } from "./shared.js?v=202612181930";
import { carUsage, fmtKm, whichCarNext } from "./trips.js?v=202612181930";

export const groupMembers = (gid) => data.members
  .filter((m) => m.group_id === gid && m.status !== "pending");
export const pendingMembers = (gid) => data.members
  .filter((m) => m.group_id === gid && m.status === "pending");

export const memberOf = (gid, uid) =>
  data.members.find((m) => m.group_id === gid && m.user_id === uid
    && m.status !== "pending");
/* Driver status is per group; rows from before the column existed
   (or a not-yet-deployed migration) count as drivers. */
export const isDriverIn = (gid, uid) => {
  const m = memberOf(gid, uid);
  return !m || m.is_driver !== false;
};


/* Only current members' cars are in the rotation. Leaving unlinks a
   member's car in the database; this filter also hides any stale link
   left by an older departure. */
export const groupCars = (gid) => data.groupCars.filter((r) => r.group_id === gid)
  .filter((r) => memberOf(gid, r.owner_id))
  .map((r) => ({ ...r, car: data.linkedCars[r.car_id] }))
  .filter((r) => r.car);

export const ownerCarLabel = (r) =>
  nameOf(r.owner_id) + "'s " + carLabel(r.car);

export function inviteLink(code) {
  return location.origin + location.pathname + "?join=" + code;
}

export function groupCarsBlock(g) {
  if (!carRotationReady)
    return `<p class="muted small">Car rotation is switching on — refresh in a minute.</p>`;
  const linked = groupCars(g.id);
  const nextCar = whichCarNext(g.id, groupMembers(g.id).map((m) => m.user_id));
  const rows = linked.map((r) => {
    const u = carUsage(g.id, r.car_id);
    const mine = r.owner_id === me.id;
    return `<div class="group-row">
      ${avatar(nameOf(r.owner_id))}
      <div class="group-row-main">
        <div class="group-row-title"><strong>${esc(ownerCarLabel(r))}</strong>
        ${nextCar && nextCar.car_id === r.car_id
          ? `<span class="badge next-car-badge">Next car</span>` : ""}</div>
        <div class="sub">${r.car.reg ? esc(r.car.reg) + " · " : ""}${u.count} use${u.count === 1 ? "" : "s"} · ${fmtKm(u.km)}${u.last
          ? " · last " + fmtDate(u.last) : " · never used"}</div>
      </div>
      ${mine ? `<button class="row-action danger" type="button"
        data-unlink-car="${r.car_id}" data-group="${g.id}">Remove</button>` : ""}
    </div>`;
  }).join("");
  const unlinkedMine = data.cars.filter((c) =>
    !linked.some((r) => r.car_id === c.id));
  const addForm = unlinkedMine.length ? `
    <form class="linkCarForm" data-group="${g.id}">
      <label>Add my car to this group
        <select name="car_id">${unlinkedMine.map((c) =>
          `<option value="${c.id}">${esc(carLabel(c))}${c.reg ? " (" + esc(c.reg) + ")" : ""}</option>`).join("")}
        </select></label>
      <button class="primary" type="submit">Add my car</button>
    </form>` : "";
  const noCarYet = membersWithoutCar(g);
  return `${rows || `<p class="empty">No cars linked yet. Members who have a car can add it here; members without one are passengers and are not in the car rotation.</p>`}
    ${nextCar ? `<p class="next-car-line">Next car: <strong>${esc(ownerCarLabel(nextCar))}</strong>
      <span class="muted">(${fmtKm(nextCar.km)} driven, used ${nextCar.count} time${nextCar.count === 1 ? "" : "s"}${nextCar.last
        ? ", last " + fmtDate(nextCar.last) : ", never used yet"})</span></p>` : ""}
    ${noCarYet ? `<p class="muted small">No car connected to this group yet: ${esc(noCarYet)}</p>` : ""}
    ${addForm}`;
}

export function membersWithoutCar(g) {
  const owners = new Set(groupCars(g.id).map((r) => r.owner_id));
  return groupMembers(g.id).filter((m) => !owners.has(m.user_id))
    .map((m) => nameOf(m.user_id)).join(", ");
}

/* Optional join questions, shared by join-by-code and invite link:
   which of your cars to connect (or skip), and driver vs passenger
   only. Both can be changed later in the Groups tab. */
export function joinOptionsFields() {
  const carField = data.cars.length ? `
        <label>Add one of your cars to this group (optional)
          <select name="car_id">
            <option value="">No car / skip for now</option>
            ${data.cars.map((c) =>
              `<option value="${c.id}">${esc(carLabel(c))}${c.reg ? " (" + esc(c.reg) + ")" : ""}</option>`).join("")}
          </select></label>`
    : `<p class="muted small">You have no car on your account — that is fine.
        You can add one later in My car and connect it to the group.</p>
       <input type="hidden" name="car_id" value="">`;
  return `${carField}
        <label>Will you drive in this group? (optional)
          <select name="is_driver">
            <option value="true" selected>Yes — I can drive</option>
            <option value="false">No — passenger only</option>
          </select></label>`;
}
export const joinChoices = (form) => {
  const f = new FormData(form);
  return { carId: f.get("car_id") || null,
           isDriver: f.get("is_driver") !== "false" };
};

export function renderGroups() {
  const blocks = data.groups.map((g) => {
    const members = groupMembers(g.id);
    const isOwner = g.owner_id === me.id;
    return `<div class="card group-card">
      <span class="eyebrow">Group</span>
      <h2>${esc(g.name)}</h2>
      <p class="muted small">Invite link — send this to the people you drive with.
        They create their own account — a car is optional — then you approve
        their join request below.</p>
      <p class="invite">${esc(inviteLink(g.invite_code))}</p>
      <p>Join code: <strong class="join-code">${esc(g.invite_code)}</strong></p>
      <button class="small-btn" data-copy="${esc(inviteLink(g.invite_code))}" type="button">Copy invite link</button>
      ${navigator.share ? `<button class="small-btn" data-share="${esc(inviteLink(g.invite_code))}" data-gname="${esc(g.name)}" type="button">Share…</button>` : ""}
      ${isOwner ? `<button class="small-btn" data-reset-invite="${g.id}" type="button">Reset invite link</button>` : ""}
      <h3>Cars in this group</h3>
      ${groupCarsBlock(g)}
      ${isOwner && pendingMembers(g.id).length ? `<h3>Join requests (${pendingMembers(g.id).length})</h3>
      ${pendingMembers(g.id).map((m) => `<div class="group-row">
        ${avatar(nameOf(m.user_id))}
        <div class="group-row-main">
          <div class="group-row-title"><strong>${esc(nameOf(m.user_id))}</strong></div>
          <div class="pill-row"><span class="badge warn">Waiting for approval</span>
          <span class="badge">${m.is_driver === false ? "Passenger only" : "Driver"}</span></div>
        </div>
        <button class="row-action toggle" type="button"
          data-approve-join="${g.id}" data-user="${m.user_id}">Approve</button>
        <button class="row-action danger" type="button"
          data-decline-join="${g.id}" data-user="${m.user_id}">Decline</button>
      </div>`).join("")}` : ""}
      <h3>Members (${members.length})</h3>
      ${members.map((m) => `<div class="group-row">
        ${avatar(nameOf(m.user_id))}
        <div class="group-row-main">
          <div class="group-row-title"><strong>${esc(nameOf(m.user_id))}</strong>${m.user_id === me.id ? `<span class="you-tag">(you)</span>` : ""}</div>
          <div class="pill-row"><span class="badge">${m.role}</span>
          <span class="badge${m.is_driver === false ? " warn" : ""}">${m.is_driver === false ? "Passenger only" : "Driver"}</span></div>
        </div>
        ${m.user_id === me.id ? `<button class="row-action toggle" type="button"
          data-toggle-driver="${g.id}" data-driver="${m.is_driver === false ? "true" : "false"}">${m.is_driver === false ? "I can drive" : "Make passenger"}</button>` : ""}
      </div>`).join("")}
      <p style="margin-top:14px">
        <button class="danger" data-leave-group="${g.id}" data-owner="${isOwner}" type="button">Leave group</button>
        ${isOwner
          ? `<button class="danger" data-del-group="${g.id}" type="button">Delete group</button>` : ""}
      </p>
    </div>`;
  }).join("");

  $("view-groups").innerHTML = `
    ${(data.pendingGroups || []).map((pg) => `<div class="card">
      <span class="eyebrow">Waiting for approval</span>
      <h2>${esc(pg.name)}</h2>
      <p class="muted small">Your join request is with the group owner.
        You will see the group's trips and expenses once they approve you.</p>
      <button class="small-btn danger" type="button"
        data-cancel-join="${pg.group_id}">Cancel request</button>
    </div>`).join("")}
    ${pendingJoinCode ? `<div class="card join-invite-card"><span class="eyebrow">Group invite</span>
      <h2>You have been invited to a group</h2>
      <p class="muted small">Two quick optional choices, then the group owner
        approves your request. You can change both later here in Groups.</p>
      <form id="pendingJoinForm">${joinOptionsFields()}
        <button class="primary" type="submit">Request to join</button>
        <button class="small-btn" type="button" id="pendingJoinDismiss">Not now</button>
      </form></div>` : ""}
    <div class="card"><h2>Create a group</h2>
      <p class="muted small">For people who drive regularly together — your house,
        family, friends. You’ll get a shareable invite link straight away.</p>
      ${data.cars.length ? `<form id="groupForm">
        <label>Group name <input name="name" required placeholder="e.g. House car"></label>
        <label>Connect your car to this group
          <select name="car_id" required>${data.cars.map((c) =>
            `<option value="${c.id}">${esc(carLabel(c))}${c.reg ? " (" + esc(c.reg) + ")" : ""}</option>`).join("")}
          </select></label>
        <p class="muted small">The group creator connects a car. People who join later do not need a car.</p>
        <button class="primary" type="submit">Create group &amp; get invite link</button>
      </form>` : `<p class="empty">To create a group, first add at least one car to your account. You can still join someone else’s group without a car.</p>
        <button class="primary" type="button" data-goto-view="car">Add your car first</button>`}
    </div>
    <div class="card"><h2>Join a group</h2>
      <form id="joinForm">
        <label>Invite code <input name="code" required placeholder="e.g. K7QX2M"
          autocapitalize="characters"></label>
        ${joinOptionsFields()}
        <button class="primary" type="submit">Request to join</button>
      </form>
    </div>
    ${blocks}`;

  if ($("groupForm")) $("groupForm").onsubmit = onCreateGroup;
  document.querySelectorAll("[data-goto-view]").forEach((b) => {
    b.onclick = () => showView(b.dataset.gotoView);
  });
  $("joinForm").onsubmit = async (e) => {
    e.preventDefault();
    await joinGroup(new FormData(e.target).get("code"), joinChoices(e.target));
  };
  if ($("pendingJoinForm")) {
    $("pendingJoinForm").onsubmit = async (e) => {
      e.preventDefault();
      const code = pendingJoinCode;
      setPendingJoinCode("");
      await joinGroup(code, joinChoices(e.target));
    };
    $("pendingJoinDismiss").onclick = () => {
      setPendingJoinCode("");
      renderGroups(); showView("groups");
    };
  }
  document.querySelectorAll("[data-approve-join]").forEach((b) => {
    b.onclick = async () => {
      const { error } = await sb.rpc("approve_join_request",
        { gid: b.dataset.approveJoin, uid: b.dataset.user });
      if (error) return mainMsg(error.message, "error");
      await refresh(nameOf(b.dataset.user) + " is in the group now. 🎉", "groups");
    };
  });
  document.querySelectorAll("[data-decline-join]").forEach((b) => {
    b.onclick = async () => {
      if (!confirm("Decline " + nameOf(b.dataset.user) + "'s join request?")) return;
      const { error } = await sb.rpc("decline_join_request",
        { gid: b.dataset.declineJoin, uid: b.dataset.user });
      if (error) return mainMsg(error.message, "error");
      await refresh("Join request declined.", "groups");
    };
  });
  document.querySelectorAll("[data-cancel-join]").forEach((b) => {
    b.onclick = async () => {
      if (!confirm("Cancel your join request?")) return;
      const { error } = await sb.rpc("leave_group", { gid: b.dataset.cancelJoin });
      if (error) return mainMsg(error.message, "error");
      await refresh("Join request cancelled.", "groups");
    };
  });
  document.querySelectorAll("[data-toggle-driver]").forEach((b) => {
    b.onclick = async () => {
      const wantDriver = b.dataset.driver === "true";
      const { error } = await sb.rpc("set_my_group_driver",
        { gid: b.dataset.toggleDriver, p_is_driver: wantDriver });
      if (error) return mainMsg(error.message, "error");
      await refresh(wantDriver
        ? "You are a driver in this group again. 🚗"
        : "You are passenger only in this group now.", "groups");
    };
  });
  document.querySelectorAll("[data-copy]").forEach((b) => {
    b.onclick = async () => {
      try { await navigator.clipboard.writeText(b.dataset.copy); mainMsg("Invite link copied.", "ok"); }
      catch { mainMsg("Copy failed — long-press the link to copy it.", "error"); }
    };
  });
  document.querySelectorAll("[data-share]").forEach((b) => {
    b.onclick = () => navigator.share({
      title: "Join my Karvault group",
      text: "Join “" + b.dataset.gname + "” on Karvault:",
      url: b.dataset.share }).catch(() => {});
  });
  document.querySelectorAll("[data-reset-invite]").forEach((b) => {
    b.onclick = async () => {
      const gid = b.dataset.resetInvite;
      const group = data.groups.find((g) => g.id === gid);
      if (!group || group.owner_id !== me.id) return;
      if (!confirm("Reset the invite link for “" + group.name + "”? " +
        "The old link and join code stop working immediately. " +
        "Existing members, trips and expenses are unaffected.")) return;
      for (let attempt = 0; attempt < 5; attempt++) {
        const code = makeInviteCode();
        if (code === group.invite_code) continue;
        const { data: updated, error } = await sb.from("groups")
          .update({ invite_code: code }).eq("id", gid).select().single();
        if (error) {
          if (error.code === "23505") continue; // invite code clash — retry
          return mainMsg(error.message, "error");
        }
        if (!updated || updated.invite_code !== code)
          return mainMsg("Invite link was not reset — only the group owner can do that.", "error");
        await refresh("Invite link reset — the old link and code no longer work. Share the new one below.", "groups");
        return;
      }
      mainMsg("Could not reset the invite link, please try again.", "error");
    };
  });
  document.querySelectorAll("[data-del-group]").forEach((b) => {
    b.onclick = async () => {
      if (!confirm("Delete this group for everyone? Its shared trips and expenses will be deleted too.")) return;
      const { error } = await sb.from("groups").delete().eq("id", b.dataset.delGroup);
      if (error) return mainMsg(error.message, "error");
      await refresh("Group deleted.");
    };
  });
  document.querySelectorAll(".linkCarForm").forEach((form) => {
    form.onsubmit = async (e) => {
      e.preventDefault();
      const carId = new FormData(form).get("car_id");
      const { error } = await sb.from("group_cars").insert({
        group_id: form.dataset.group, car_id: carId, owner_id: me.id });
      if (error) return mainMsg(error.message, "error");
      await refresh("Your car is in the rotation. 🚗", "groups");
    };
  });
  document.querySelectorAll("[data-unlink-car]").forEach((b) => {
    b.onclick = async () => {
      if (!confirm("Remove your car from this group rotation?")) return;
      const { error } = await sb.from("group_cars").delete()
        .eq("group_id", b.dataset.group).eq("car_id", b.dataset.unlinkCar);
      if (error) return mainMsg(error.message, "error");
      await refresh("Car removed from the group.", "groups");
    };
  });
  document.querySelectorAll("[data-leave-group]").forEach((b) => {
    b.onclick = async () => {
      const gid = b.dataset.leaveGroup;
      const others = groupMembers(gid).filter((m) => m.user_id !== me.id);
      const warn = b.dataset.owner === "true"
        ? (others.length
            ? "Leave this group? Ownership passes to " + nameOf(others[0].user_id) +
              ", and your car is removed from the group rotation. Past trips and expenses stay."
            : "Leave this group? You are the only member, so the group will be deleted.")
        : "Leave this group? Your car is removed from the group rotation. Past trips and expenses stay.";
      if (!confirm(warn)) return;
      let { error } = await sb.rpc("leave_group", { gid });
      if (error && (error.code === "PGRST202" || /function/i.test(error.message || ""))) {
        // Migration not deployed yet: unlink my cars, then leave.
        await sb.from("group_cars").delete()
          .eq("group_id", gid).eq("owner_id", me.id);
        ({ error } = await sb.from("group_members").delete()
          .eq("group_id", gid).eq("user_id", me.id));
      }
      if (error) return mainMsg(error.message, "error");
      await refresh("You left the group. Your car was removed from its rotation.");
    };
  });
}

export function makeInviteCode() {
  const chars = "ABCDEFGHJKMNPQRSTUVWXYZ23456789"; // no look-alikes
  let code = "";
  const buf = new Uint32Array(6);
  crypto.getRandomValues(buf);
  buf.forEach((n) => { code += chars[n % chars.length]; });
  return code;
}

export async function onCreateGroup(e) {
  e.preventDefault();
  const f = new FormData(e.target);
  const name = (f.get("name") || "").trim();
  const carId = f.get("car_id") || "";
  if (!data.cars.length) {
    showView("car");
    mainMsg("Add at least one car to your account before creating a group. You can still join a group without a car.", "error");
    return;
  }
  if (!data.cars.some((c) => c.id === carId))
    return mainMsg("Choose which of your cars to connect to this group.", "error");
  for (let attempt = 0; attempt < 5; attempt++) {
    // One transaction: group + owner membership + connected car.
    let { error } = await sb.rpc("create_group", {
      p_name: name, p_car_id: carId, p_invite_code: makeInviteCode() });
    if (error && (error.code === "PGRST202" || /function/i.test(error.message || ""))) {
      // Migration not landed yet: old three-step create with rollback.
      const ins = await sb.from("groups")
        .insert({ name, owner_id: me.id, invite_code: makeInviteCode() })
        .select().single();
      if (ins.error) {
        if (ins.error.code === "23505") continue; // code clash — retry
        return mainMsg(ins.error.message, "error");
      }
      const group = ins.data;
      const { error: mErr } = await sb.from("group_members")
        .insert({ group_id: group.id, user_id: me.id, role: "owner" });
      if (mErr) return mainMsg(mErr.message, "error");
      const { error: cErr } = await sb.from("group_cars")
        .insert({ group_id: group.id, car_id: carId, owner_id: me.id });
      if (cErr) {
        await sb.from("groups").delete().eq("id", group.id);
        return mainMsg("Group not created — your car could not be connected: " +
          cErr.message, "error");
      }
      error = null;
    }
    if (error) {
      if (error.code === "23505") continue; // invite code clash — retry
      return mainMsg(error.message, "error");
    }
    await refresh("Group created and your car is connected — share the invite link below. 🎉", "groups");
    return;
  }
  mainMsg("Could not create the group, please try again.", "error");
}

export async function joinGroup(code, choices) {
  choices = choices || { carId: null, isDriver: true };
  let { data: result, error } = await sb.rpc("request_join_group", {
    code: String(code || "").trim(),
    p_is_driver: choices.isDriver,
    p_car_id: choices.carId || null });
  if (error && (error.code === "PGRST202" || /function/i.test(error.message || ""))) {
    // Migration not deployed yet: old instant join.
    const old = await sb.rpc("join_group_by_code", {
      code: String(code || "").trim(),
      p_is_driver: choices.isDriver,
      p_car_id: choices.carId || null });
    error = old.error;
    result = old.data ? { name: old.data.name, status: "approved" } : null;
  }
  if (error) {
    setPendingJoinCode("");
    renderAll(); showView("groups"); mainMsg(error.message, "error"); return;
  }
  if (result && result.status === "pending") {
    await refresh("Request sent to join \u201c" + result.name +
      "\u201d — the group owner needs to approve you first.", "groups");
    return;
  }
  await refresh("You joined \u201c" + (result ? result.name : "the group") + "\u201d" +
    (choices.isDriver ? " as a driver" : " as passenger only") +
    (choices.carId ? ", with your car connected" : "") +
    ". Its shared trips and expenses now connect to your account.", "groups");
}
