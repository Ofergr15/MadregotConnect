import { writeFileSync } from 'node:fs';

/** Used by test-profile.mjs: per file, the seconds spent importing, setting up a DOM and running tests. */
export default class ProfileReporter {
  files = [];

  onTestModuleEnd(mod) {
    const d = mod.diagnostic();
    this.files.push({
      file: mod.moduleId,
      pool: mod.project.name,
      load: d.collectDuration + d.setupDuration,
      env: d.environmentSetupDuration,
      run: d.duration,
      tests: [...mod.children.allTests()].map((t) => ({ title: t.fullName, ms: t.diagnostic()?.duration ?? 0, state: t.result().state })),
    });
  }

  onTestRunEnd() {
    writeFileSync(process.env.TEST_PROFILE_OUT, JSON.stringify(this.files));
  }
}
