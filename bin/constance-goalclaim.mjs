// One repo per Constance goal: before a goal starts, its folder's git repo is
// claimed for the running instance so two Constances never work the same
// repository at once (bin/constance-instances.mjs keeps the claims). A folder
// that is not inside a git repo has nothing to claim and always proceeds.
//
//   claimForGoal({ instance, dir, shared, pid, env })
//       -> { ok: true, repo }               repo claimed (or null: not a repo)
//       -> { ok: false, holder, message }   another LIVE instance holds it
//   releaseForGoal({ instance, dir, shared, pid, env })
//       releases this instance's claim; never throws. Pass the same pid the
//       claim recorded (the driver pid) so the release matches it.
import { claimRepo, releaseRepo } from "./constance-instances.mjs";

const NOT_A_REPO = /not a git repository|could not resolve the git dir/;
const HELD_BY = /already claimed by Constance ([A-C])/;

export function claimForGoal({ instance, dir, shared, pid, env } = {}) {
  try {
    const { repo } = claimRepo(instance, dir, shared, { pid, env });
    return { ok: true, repo };
  } catch (e) {
    const msg = (e && e.message) || String(e);
    if (NOT_A_REPO.test(msg)) return { ok: true, repo: null };
    const held = HELD_BY.exec(msg);
    if (held) {
      return {
        ok: false,
        holder: held[1],
        message: `This folder's git repo is already used by Constance ${held[1]}. Stop that goal first or pick another folder.`,
      };
    }
    throw e;
  }
}

export function releaseForGoal({ instance, dir, shared, pid, env } = {}) {
  try { releaseRepo(instance, dir, shared, { pid, env }); } catch {}
}
