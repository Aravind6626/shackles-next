'use client';

import { useState, useTransition } from "react";
import { deleteTeam, deleteTeamMember, lockTeamByAdmin, unlockTeamByAdmin } from "@/server/actions/event-logistics";

type TeamDeleteFormProps = {
  teamId: string;
  teamName: string;
  eventId: string;
};

type MemberDeleteFormProps = {
  registrationId: string;
  fullName: string;
  hasTeam: boolean;
  eventId: string;
};

export function TeamDeleteForm({ teamId, teamName, eventId }: TeamDeleteFormProps) {
  const [isPending, startTransition] = useTransition();

  const handleDelete = () => {
    const ok = window.confirm(`Delete team "${teamName}" and all its members from this event?`);
    if (!ok) return;

    startTransition(async () => {
      const result = await deleteTeam({ teamId, eventId });
      if (result.success) {
        window.location.reload();
      } else {
        alert(result.error || "Failed to delete team");
      }
    });
  };

  return (
    <button
      type="button"
      onClick={handleDelete}
      disabled={isPending}
      style={{ pointerEvents: 'auto' }}
      className="relative z-10 rounded-sm border border-red-300 px-2 py-1 text-[11px] font-semibold text-red-700 hover:bg-red-50 disabled:opacity-50 cursor-pointer"
    >
      {isPending ? "Deleting..." : "Delete Team"}
    </button>
  );
}

export function MemberDeleteForm({ registrationId, fullName, hasTeam, eventId }: MemberDeleteFormProps) {
  const [isPending, startTransition] = useTransition();

  const handleDelete = () => {
    const ok = window.confirm(`Delete ${fullName} from this event registration?`);
    if (!ok) return;

    startTransition(async () => {
      const result = await deleteTeamMember({ registrationId, eventId });
      if (result.success) {
        window.location.reload();
      } else {
        alert(result.error || "Failed to delete member");
      }
    });
  };

  return (
    <button
      type="button"
      onClick={handleDelete}
      disabled={isPending}
      style={{ pointerEvents: 'auto' }}
      className="relative z-10 rounded-sm border border-red-300 px-2 py-1 text-[11px] font-semibold text-red-700 hover:bg-red-50 disabled:opacity-50 cursor-pointer"
    >
      {isPending ? "Deleting..." : (hasTeam ? "Delete Member" : "Delete Participant")}
    </button>
  );
}

type LockTeamButtonProps = {
  teamId: string;
  teamName: string;
  eventId: string;
};

export function LockTeamButton({ teamId, teamName, eventId }: LockTeamButtonProps) {
  const [isPending, startTransition] = useTransition();

  const handleLock = () => {
    const ok = window.confirm(`Lock team "${teamName}"? This will prevent new members from joining and trigger email notifications to the team.`);
    if (!ok) return;

    startTransition(async () => {
      const result = await lockTeamByAdmin({ teamId, eventId });
      if (result.success) {
        window.location.reload();
      } else {
        alert(result.error || "Failed to lock team");
      }
    });
  };

  return (
    <button
      type="button"
      onClick={handleLock}
      disabled={isPending}
      style={{ pointerEvents: 'auto' }}
      className="relative z-10 rounded-sm border border-emerald-300 px-2 py-1 text-[11px] font-semibold text-emerald-700 hover:bg-emerald-50 disabled:opacity-50 cursor-pointer"
    >
      {isPending ? "Locking..." : "Lock Team"}
    </button>
  );
}

type UnlockTeamButtonProps = {
  teamId: string;
  teamName: string;
  eventId: string;
};

export function UnlockTeamButton({ teamId, teamName, eventId }: UnlockTeamButtonProps) {
  const [isPending, startTransition] = useTransition();

  const handleUnlock = () => {
    const ok = window.confirm(`Unlock team "${teamName}"? This will reopen the team with a fresh join code so members can be added or changed.`);
    if (!ok) return;

    startTransition(async () => {
      const result = await unlockTeamByAdmin({ teamId, eventId });
      if (result.success) {
        window.location.reload();
      } else {
        alert(result.error || "Failed to unlock team");
      }
    });
  };

  return (
    <button
      type="button"
      onClick={handleUnlock}
      disabled={isPending}
      style={{ pointerEvents: 'auto' }}
      className="relative z-10 rounded-sm border border-amber-300 px-2 py-1 text-[11px] font-semibold text-amber-700 hover:bg-amber-50 disabled:opacity-50 cursor-pointer"
    >
      {isPending ? "Unlocking..." : "Unlock Team"}
    </button>
  );
}