# Night questions — one file per PR

Open owner questions from the unattended runs, each with the safe default the PR shipped.

**Every PR writes its own file here** instead of appending to a shared list, so two branches
never conflict on the same lines:

- name: `task-<NNN>-<slug>.md` (task number zero-padded to 3 digits), or `pr-<number>-<slug>.md`
  when there is no task number;
- content: a `# Task NNN — title` heading, then one bullet per question:
  `- **The question?** Default shipped: … (what happens if you say otherwise).`;
- when the owner answers, delete the file in the PR that applies the answer (or edit it to say
  what was decided).

`docs/night-questions.md` (the old shared file) is only a pointer now. Branches opened before
this change still append to it; when one of them conflicts there, move its section into a file
here (`git merge` does this cleanly with the `merge=union` rule in `.gitattributes` for local
merges; GitHub's merge button ignores it, so resolve by hand there).
