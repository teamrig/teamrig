# Changelog

## [0.624.0](https://github.com/teamrig/teamrig/compare/teamrig-v0.623.0...teamrig-v0.624.0) (2027-01-02)


### Features

* **hire:** a performance owner role, asked for from 10 sessions on (T8466) ([229d6b5](https://github.com/teamrig/teamrig/commit/229d6b58d7f2cb3d344aa88787855dcdca3e2240))
* **hooks:** marks that tell whether a conversation got its start (T8093) ([3b2c52a](https://github.com/teamrig/teamrig/commit/3b2c52a2de8bd05ee9893f887937c911bd8756f4))
* **issues:** a public post names no performance owner of the team (T8466) ([0646bb2](https://github.com/teamrig/teamrig/commit/0646bb2849e6b8dcd34983cdf3ba5b3604e4967b))


### Bug Fixes

* **hooks:** the next prompt gives the start a cut start hook did not (T8093) ([a8b5bf2](https://github.com/teamrig/teamrig/commit/a8b5bf2004c87696029bc7626904c3c800da09b2))
* **queue:** refuse a merge its tab may not run before it waits (T8093) ([1a33687](https://github.com/teamrig/teamrig/commit/1a33687e9c0a322f50adb271b5af8edb2c80448e))

## [0.623.0](https://github.com/teamrig/teamrig/compare/teamrig-v0.622.0...teamrig-v0.623.0) (2027-01-02)


### Features

* **hooks:** a refusal report and kept tool-end text ask before they are written (T7732) ([962ea5f](https://github.com/teamrig/teamrig/commit/962ea5f9121cc6011ae1b4819d08bd5383176c25))
* **hooks:** a tab's compaction marks ask before they are written (T7732) ([704ad01](https://github.com/teamrig/teamrig/commit/704ad01dd1dc13035ef4d201c220411154533b6e))
* **hooks:** shown inbox lines and a role allow ask before they are recorded (T7732) ([a9de0dc](https://github.com/teamrig/teamrig/commit/a9de0dc83a18a1c2762418f97d96d8c5e50e5be7))
* **hooks:** the sandbox writer asks before it runs a line (T7732) ([8c5f87a](https://github.com/teamrig/teamrig/commit/8c5f87a7293a68fafc97bb71a650bb241fba77dc))
* **hooks:** the two holds on a send ask before they record or post (T7732) ([a923d16](https://github.com/teamrig/teamrig/commit/a923d16f40e8ac7036ff1e1d62975cad42e7adef))
* **serve:** a hook run asks before an act that happens only once, and a hook thread hands it back (T7732) ([1d29d56](https://github.com/teamrig/teamrig/commit/1d29d56efa885370afeb306f4a5af6f7a4b2d40c))
* **serve:** a hook thread can hand a run back to its caller, answered as an unsigned 409 (T7732) ([b9654fd](https://github.com/teamrig/teamrig/commit/b9654fdfd94e997f24396d8ae045d8dea91fd683))


### Bug Fixes

* **serve:** a hook call carries no teamrig variable named as a secret (T7732) ([c3a75df](https://github.com/teamrig/teamrig/commit/c3a75dfb7d5d159b7749fe76de36e017588a659a))
* **serve:** a hook call goes on the connection that carried the proof (T7732) ([5c3432c](https://github.com/teamrig/teamrig/commit/5c3432c89c0517f8d2076374efeda8e91c25fbfa))

## [0.622.0](https://github.com/teamrig/teamrig/compare/teamrig-v0.621.0...teamrig-v0.622.0) (2027-01-02)


### Features

* **docs:** a tool draws the social kit's PNG and JPEG files from the brand SVGs (T6692) ([2468034](https://github.com/teamrig/teamrig/commit/2468034e8cf6132144f454bb62b110888a95aa2d))


### Bug Fixes

* **hooks:** a prompt moves the session's record to its own conversation (T8030) ([ba4b96d](https://github.com/teamrig/teamrig/commit/ba4b96df91ae6a6a33f68f9cf43258d6e4f73f5d))
* **queue:** a step whose line pushes is never refused as a check CI repeats, whatever its kind (T8484) ([51ece1f](https://github.com/teamrig/teamrig/commit/51ece1f7912bee2056020c14fe7c7145f085c7b8))

## [0.621.0](https://github.com/teamrig/teamrig/compare/teamrig-v0.620.0...teamrig-v0.621.0) (2027-01-02)


### Features

* **config:** delivery.repos.&lt;name&gt;.ciRepeats names the local checks a repository's CI repeats (T8429) ([a803496](https://github.com/teamrig/teamrig/commit/a803496dfceadfc10a4762f72e41ad07338a5687))
* **queue:** a check the repository's CI repeats is refused unless --local-why says why it runs here (T8429) ([0012a49](https://github.com/teamrig/teamrig/commit/0012a49e33f856bd587ebd27110ff86b21495154))
* **queue:** a pure rule reads whether a step repeats a check the repository's CI runs (T8429) ([01741a6](https://github.com/teamrig/teamrig/commit/01741a6ce10579574cbac4d32f729e3e875a8fe2))
* **queue:** a step's records carry why it runs a check CI repeats (T8429) ([5819a46](https://github.com/teamrig/teamrig/commit/5819a4693734d6dd44e6cf5d8d2bb2c8ff4aa75a))
* **recall:** answer a question on the command line ([353fe14](https://github.com/teamrig/teamrig/commit/353fe14b311b67208168096485a22460c99f4bc2))
* **recall:** build the recall index on the command line ([cd0e818](https://github.com/teamrig/teamrig/commit/cd0e818ff4b81ebb65afc526c6a1fb1506274c95))
* **recall:** keep a task that stays off the tracker to its owner and leaders ([#3903](https://github.com/teamrig/teamrig/issues/3903)) ([47fd228](https://github.com/teamrig/teamrig/commit/47fd22812304e19142e687df2ec50402e1fa3ab0))
* **recall:** leave out a hit whose source changed since the index was built ([#3903](https://github.com/teamrig/teamrig/issues/3903)) ([5447b2f](https://github.com/teamrig/teamrig/commit/5447b2f831a6b8c8bca5b7d438ced1ebcc583773))
* **recall:** say in one place who may use the recall index ([86f33bd](https://github.com/teamrig/teamrig/commit/86f33bd1fd3503310e4df5e0bbcdb1fbd73730e3))
* **recall:** say what each AI CLI gives recall ([955254a](https://github.com/teamrig/teamrig/commit/955254a4929431b16be463e942d0aa04a02cfbd9))
* **test:** teamrig test refuses a check CI repeats before its log is made, and takes --local-why (T8429) ([d4dec06](https://github.com/teamrig/teamrig/commit/d4dec063d2fddb83a7492cd2d13f527f902fc20a))


### Bug Fixes

* **recall:** look past hits that cannot be shown until five can ([#3903](https://github.com/teamrig/teamrig/issues/3903)) ([29e64ec](https://github.com/teamrig/teamrig/commit/29e64ec0f7cd8861ad9e0a07147f58fa7273c788))
* **recall:** name a skipped case record by its id alone ([#3903](https://github.com/teamrig/teamrig/issues/3903)) ([57681f7](https://github.com/teamrig/teamrig/commit/57681f750313a4438256cfef3e8a587b81dfa9c3))

## [0.620.0](https://github.com/teamrig/teamrig/compare/teamrig-v0.619.0...teamrig-v0.620.0) (2027-01-02)


### ⚠ BREAKING CHANGES

* **queue:** no queued step starts while over host.cpuMaxPct of the CPU is used

### Features

* **check:** OFF-HELPS tells the lead of an off-by-default feature the team's data says would help ([#1864](https://github.com/teamrig/teamrig/issues/1864)) ([d4ee946](https://github.com/teamrig/teamrig/commit/d4ee946b33ec5c777670a26fe6e9ca60a47dc867))
* **cli:** github discussion create opens a discussion on a team repository (T7756) ([401537f](https://github.com/teamrig/teamrig/commit/401537f9fb6830aed7c36e499a5b932ea3fe8de6))
* **cli:** withdraw --what takes a detached run's id, and lists a step by it (T7088) ([e342df1](https://github.com/teamrig/teamrig/commit/e342df140816552a3a59e89c0bce974b803f0b42))
* **config:** featureHints.dismiss lists the off-by-default features the lead silenced ([#1864](https://github.com/teamrig/teamrig/issues/1864)) ([21439a3](https://github.com/teamrig/teamrig/commit/21439a36efa44e72df2868d24b39617d47ba81fa))
* **github:** the connector opens a discussion (T7756) ([d4c5a55](https://github.com/teamrig/teamrig/commit/d4c5a551f832713fee42e16f6629ebac4760fc56))
* **hook:** a helper launch is refused while the host's CPU is full ([e308798](https://github.com/teamrig/teamrig/commit/e3087981f9ef12db86374a3256304d7e039a165d))
* **hosts:** a host's plugin port plans the marketplace's own auto-update, a person's choice kept (T7650) ([a2f8e10](https://github.com/teamrig/teamrig/commit/a2f8e103913c3fcc71fd7d29d9f6079617db9bfa))
* **install:** install and setup hosts turn on the AI CLI's own update of teamrig's marketplace (T7650) ([b3cae36](https://github.com/teamrig/teamrig/commit/b3cae36629a42151eb389a160aeedbd5ddb575e9))
* **issues:** a tracker may open a discussion, an optional capability (T7756) ([c7e218a](https://github.com/teamrig/teamrig/commit/c7e218ab87db6bb4667a7bcc3b5f148346fce130))
* **kit:** kit auto-update follows the stable channel for a person who never chose (T7650) ([a6cfcca](https://github.com/teamrig/teamrig/commit/a6cfccaf6860997f6979bbd95e61bb3783b1de0b))
* **open:** no tab opens while the host's CPU is full ([cb22d86](https://github.com/teamrig/teamrig/commit/cb22d8689b60cd7cbc056d3c26a56962d36b86be))
* **queue:** a follow wait's record carries its detached run (T7088) ([84e78fa](https://github.com/teamrig/teamrig/commit/84e78fa1dce6a041db16a639da63a0ab182d1289))
* **queue:** a heavy step runs no more processes at once than the CPU ceiling leaves room for (T8427) ([5272ba0](https://github.com/teamrig/teamrig/commit/5272ba04fad8012d6eab164303ee2d22f80ec279))
* **queue:** a person is told once the CPU has held queued work for an hour ([2b1ce71](https://github.com/teamrig/teamrig/commit/2b1ce71681e32c38a055e8d6056cc91ae2a567c1))
* **queue:** no queued step starts while over host.cpuMaxPct of the CPU is used ([550fa5e](https://github.com/teamrig/teamrig/commit/550fa5e71ffffd9b43927a0dcb3ac628ec873d43))
* **queue:** one shared reading of the host's CPU says whether a start fits ([b1c01c8](https://github.com/teamrig/teamrig/commit/b1c01c86f229ab0000e812cb0e1bb2b317dd52c3))
* **refresh:** a restart that needs a new tab waits for the host's CPU ([ae96f0a](https://github.com/teamrig/teamrig/commit/ae96f0a6bb92a08c6d3b72e34f46f15aa88a69ec))
* **setup:** a team split copies featureHints to the child, as it does every setting ([#1864](https://github.com/teamrig/teamrig/issues/1864)) ([0e643d5](https://github.com/teamrig/teamrig/commit/0e643d5461430b24a49497f3a2f87e7080f7b32d))
* **ui:** an agent opens no UI window while the host's CPU is full ([537a419](https://github.com/teamrig/teamrig/commit/537a41980e2abbc22d303e1931f68caca342fa0c))
* **wake:** a wake the host has no CPU for is held as one file, by urgency ([9b7c800](https://github.com/teamrig/teamrig/commit/9b7c8003744705429a8a0180b8d845720be4ef8c))
* **wake:** no wake or retry starts a turn while the host is full ([b60978b](https://github.com/teamrig/teamrig/commit/b60978bee8eca5b5dc6254e96f408ffae397e075))
* **wake:** wakes held by a full host are told of after an hour, as steps are ([c524081](https://github.com/teamrig/teamrig/commit/c524081dfa22f4abdf86d5364a42e3cf677a9c0d))


### Bug Fixes

* **check:** OFF-HELPS offers no import of a repository another team of the tree lists ([#1864](https://github.com/teamrig/teamrig/issues/1864)) ([db2d1c9](https://github.com/teamrig/teamrig/commit/db2d1c9cf3695040c64bf73290f3e385e785cfd6))
* **ci:** the typecheck runs in parts, so no tsc run nears Node's 2 GB heap (T8448) ([be36349](https://github.com/teamrig/teamrig/commit/be36349bad04c2cf4ac64b7b0f55f71380e64055))
* **config:** host.cpuMaxPct is named a resource change, the owner's to set ([08e217d](https://github.com/teamrig/teamrig/commit/08e217d199e953b6e52e8ad3f58e8f47ba16e7dc))
* **hire:** a hire its plan refuses waits for no reading of the host ([9e41068](https://github.com/teamrig/teamrig/commit/9e41068847cfe0c1da27e99279f202b3976b4572))
* **hooks:** the needs-you hook runs again only when a tab's ask changes (T8104) ([4cbd351](https://github.com/teamrig/teamrig/commit/4cbd351bb6731d48732c2dfd39f258cb4831449a)), closes [#4017](https://github.com/teamrig/teamrig/issues/4017)
* **install:** the AI CLI's own update is left alone where teamrig kit use pinned a version (T7650) ([30cd052](https://github.com/teamrig/teamrig/commit/30cd052ea2a10c578b6ea8aa0833b7654f181d0c))
* **install:** the AI CLI's own update is left alone where the records of the version in use disagree (T8412) ([c158e20](https://github.com/teamrig/teamrig/commit/c158e201f8668d442a81a7c5dfb161e41705e848))
* **install:** the AI CLI's own update is turned on only for a marketplace of teamrig's own repository (T7650) ([0eba772](https://github.com/teamrig/teamrig/commit/0eba772145c4f042c163aa69db5db1ff56a95c3a))
* **queue:** a detached log says its process is every session's dispatcher, and names the withdraw (T7088) ([546ea8f](https://github.com/teamrig/teamrig/commit/546ea8f0a6f3ee8c80457acb973a246678cba31b))
* **queue:** a last telling dated ahead of now keeps no one untold of a full host ([ace165f](https://github.com/teamrig/teamrig/commit/ace165f9321d3fc4a2478ee9aa830f194ed6f825))
* **queue:** a step that waited meets the guards and install check again ([a8eb52b](https://github.com/teamrig/teamrig/commit/a8eb52b206d8549f24f21b4311f5af3837a58871))
* **queue:** an older teamrig on the host holds no step behind a light one ([778b2a6](https://github.com/teamrig/teamrig/commit/778b2a6ac58133400a526c1d67773d537e6fda68))
* **setup:** a team split off its parent keeps the host's CPU ceiling ([f44642a](https://github.com/teamrig/teamrig/commit/f44642afaf4e6084adc9144650d8b6b08d829356))
* **ship:** a branch pruned mid-read no longer ends the leftover sweep (T7959) ([f082c3d](https://github.com/teamrig/teamrig/commit/f082c3dc26ea899044d6c755cf148b1c96cc793b))
* **ship:** ship.ts pr takes an approved head that was only rebased (T8200) ([c25cc3b](https://github.com/teamrig/teamrig/commit/c25cc3bd580fb9c47976562cadc9740afaa0d860))
* **wake:** a held wake that cannot be released stops no other wake of the pass ([034b48d](https://github.com/teamrig/teamrig/commit/034b48d2b440b4ac28eada16d248af7787d7ba39))


### Performance Improvements

* **events:** publish and announce each document as soon as it is ready (T7844) ([9a9aaee](https://github.com/teamrig/teamrig/commit/9a9aaee793105937790e669f83bd8cddf138df95)), closes [#3907](https://github.com/teamrig/teamrig/issues/3907)
* **open:** a full CPU refuses a tab before the host's processes are listed ([2b5e1a6](https://github.com/teamrig/teamrig/commit/2b5e1a66aea90ee015af6b1a28b0c0e582f99638))

## [0.619.0](https://github.com/teamrig/teamrig/compare/teamrig-v0.618.0...teamrig-v0.619.0) (2027-01-01)


### Features

* **cleanup:** cleanup runaway ends only what is in the caller's scope (T7645) ([18ecf97](https://github.com/teamrig/teamrig/commit/18ecf97efdebd0606d84379274ba6577e2c6bd40))
* **cli:** check flags each runaway process on this host to the lead as RUNAWAY (T7645) ([a1e4f4a](https://github.com/teamrig/teamrig/commit/a1e4f4a86cbb08dddd1adb5995075328d76012ba))
* **cli:** read this host's runaways beside every team's running steps (T7645) ([907b1bc](https://github.com/teamrig/teamrig/commit/907b1bcbcb651922f3cb1477805244b1dd4a1b4d))
* **cli:** teamrig cleanup runaway lists this host's runaways and ends them with --yes (T7645) ([e8d9555](https://github.com/teamrig/teamrig/commit/e8d9555ddcad78ae50bdf8bd1e2900a005ff9abe))
* **config:** register.check.runawayCpuMinutes, the CPU time past which a process may be a runaway (T7645) ([d721341](https://github.com/teamrig/teamrig/commit/d7213419697cfc67bb7c55df44ff00b6a65f69fa))
* **open:** a census of runaway processes, by CPU time and where they hang (T7645) ([bcc00ca](https://github.com/teamrig/teamrig/commit/bcc00ca2aeb70786a2571e4c62ff77abb1e3e03d))
* **open:** the ps listing reads each process's age (T7645) ([f027e2f](https://github.com/teamrig/teamrig/commit/f027e2fad7b6e2ed41f21233e81c1886a3040e83))
* **open:** the ps listing reads each process's CPU time (T7645) ([013ae10](https://github.com/teamrig/teamrig/commit/013ae1087972d964c6e2b6d43928100eacb177bd))
* **open:** the Windows process listing reads each process's CPU time (T7645) ([d05a9d4](https://github.com/teamrig/teamrig/commit/d05a9d4b889b3fec2adc92a96f180360a614f543))


### Bug Fixes

* **ship:** a landed merge reads only its own task's branches on origin (T8156) ([360d32a](https://github.com/teamrig/teamrig/commit/360d32a1b3243d307b358973996d930c86159c2d))


### Performance Improvements

* **cli:** the idle pass lists the host's processes once per kind of list ([bbab819](https://github.com/teamrig/teamrig/commit/bbab819c275ac67bcb434b4eceb389271ea88b44))
* **queue:** a look that cannot take a turn may use a shared ticket read (T7997) ([7ce98a5](https://github.com/teamrig/teamrig/commit/7ce98a5fc1ae2ea51d4d284c89de35603475a508))
* **queue:** a reader of the line's tickets that many steps can share (T7997) ([0cecec6](https://github.com/teamrig/teamrig/commit/0cecec632dd2e217c2c1b069f88c12e3970beadf))
* **queue:** the steps waiting in one dispatcher share their ticket reads (T7997) ([a874107](https://github.com/teamrig/teamrig/commit/a874107f76a971156d79cc8704a7e7d30ece20ad))

## [0.618.0](https://github.com/teamrig/teamrig/compare/teamrig-v0.617.3...teamrig-v0.618.0) (2027-01-01)


### Features

* **core:** a port that makes a folder the user's alone, 0700 on POSIX (T7239) ([cf859b4](https://github.com/teamrig/teamrig/commit/cf859b42b68cf11c82ac26eaca923c141cf53774))
* **kit:** each session start and kit install make the kit home user-only (T7239) ([2ab8ed5](https://github.com/teamrig/teamrig/commit/2ab8ed53f8fee1d2c03ba0fa811fb5ebb6ba72da))


### Bug Fixes

* **cli:** read the user's id through a specced helper, so node-main keeps its branch floor (T7239) ([dc0754b](https://github.com/teamrig/teamrig/commit/dc0754b76aab3c2e396749af262c108404440b48))
* **core:** the private-folder port reports its own line, so the hook path loads no new module (T7239) ([23c549e](https://github.com/teamrig/teamrig/commit/23c549e4f915cadbbba9fc0c5d31cdd570c8c799))

## [0.617.3](https://github.com/teamrig/teamrig/compare/teamrig-v0.617.2...teamrig-v0.617.3) (2027-01-01)


### Bug Fixes

* **scrub:** the tree scan reads 16 files at once, not one at a time (T8107) ([872caf2](https://github.com/teamrig/teamrig/commit/872caf27dc607132c59b3e2302a700b53c22bc1f))

## [0.617.2](https://github.com/teamrig/teamrig/compare/teamrig-v0.617.1...teamrig-v0.617.2) (2027-01-01)


### Bug Fixes

* **public-text:** count a block or a process substitution as run later ([#3599](https://github.com/teamrig/teamrig/issues/3599)) ([5fdb2f0](https://github.com/teamrig/teamrig/commit/5fdb2f058d35af6a4805efb906be26d1d850dd88))
* **public-text:** count a group behind a push, and a glob behind a variable ([#3599](https://github.com/teamrig/teamrig/issues/3599)) ([00a6b14](https://github.com/teamrig/teamrig/commit/00a6b14c31ffefc3a0f1f3743bfef41e4537a3a6))
* **public-text:** count gh repo commands, HOMEDRIVE and unshare for a push ([#3599](https://github.com/teamrig/teamrig/issues/3599)) ([6f0e38f](https://github.com/teamrig/teamrig/commit/6f0e38fd1b92cf6c962657a30c1cfa687471da2e))
* **public-text:** count scripts without an ending and git folders named late ([#3599](https://github.com/teamrig/teamrig/issues/3599)) ([b15ef60](https://github.com/teamrig/teamrig/commit/b15ef608efa0ed9fcb6d0fca3fe8a21b08a2fe70))
* **public-text:** count what a push pipes its output to ([#3599](https://github.com/teamrig/teamrig/issues/3599)) ([f3e0376](https://github.com/teamrig/teamrig/commit/f3e03767647b1741205430c80bfde3eff9c5379f))
* **public-text:** count what an earlier push sets or moves in the clone ([#3599](https://github.com/teamrig/teamrig/issues/3599)) ([8d2969e](https://github.com/teamrig/teamrig/commit/8d2969e3fd9292e7500ac04cb60759e515de0d61))
* **public-text:** read --all to a mirror and a two-sided ^ refspec as git does ([#3599](https://github.com/teamrig/teamrig/issues/3599)) ([a63c4d4](https://github.com/teamrig/teamrig/commit/a63c4d445e7ff7e23cf07ac55909d58afdfe8149))
* **public-text:** read a quoted glob beside a variable as plain text ([#3599](https://github.com/teamrig/teamrig/issues/3599)) ([f2d28b8](https://github.com/teamrig/teamrig/commit/f2d28b82872b8819a188226569ddaa6ca0bce63a))

## [0.617.1](https://github.com/teamrig/teamrig/compare/teamrig-v0.617.0...teamrig-v0.617.1) (2027-01-01)


### Bug Fixes

* **install:** a host plugin older than the kit is updated, and the self-check fails on one left behind (T7975) ([6953fc3](https://github.com/teamrig/teamrig/commit/6953fc33dc8e0342e15309222747591e0ad165db))

## [0.617.0](https://github.com/teamrig/teamrig/compare/teamrig-v0.616.0...teamrig-v0.617.0) (2026-12-30)


### ⚠ BREAKING CHANGES

* **plugin-api:** an adapter built for plugin API 4.x is refused by name until it is rebuilt for 5.0.0. A label's name and description, a comment, an issue's new body and a new issue's title and body reach an adapter as a PostText, which it opens with `openPostText` where it sends it, in place of a string.

### Features

* **issues:** a body that names a team role gets a note, not a refusal (T7902) ([0d002fa](https://github.com/teamrig/teamrig/commit/0d002fa1d2a0be75225ed50ce4d7311a6d12bacd))
* **issues:** a host makes a label only of a name and a description the gate passed (T7902) ([ed51190](https://github.com/teamrig/teamrig/commit/ed51190d74ebf9ce1d174ede6d6c63dcee150861))
* **issues:** a host opens an issue only with a title and a body the gate passed (T7902) ([861143e](https://github.com/teamrig/teamrig/commit/861143e7019fdca476d4593794f4cbc2016c1d42))
* **issues:** a host posts and edits a comment only of a text the gate passed (T7902) ([b2ef141](https://github.com/teamrig/teamrig/commit/b2ef141f1f5cf4ee3bd6cb747e387c9fddadb9c3))
* **issues:** a host replaces a body only with a text the gate passed (T7902) ([fdc9c61](https://github.com/teamrig/teamrig/commit/fdc9c61fcdde0ccfc6ce02d2e8434761cabff574))
* **issues:** a label is checked where it is made, its name and its description (T7902) ([0377112](https://github.com/teamrig/teamrig/commit/0377112ed644eadf7488c70724bba0fa7b831f30))
* **issues:** a reply is checked as it is posted, its joined lines included (T7902) ([4dc3567](https://github.com/teamrig/teamrig/commit/4dc3567b48c647fd29b9b69ca3ffb2a30caaf6fa))
* **issues:** an issue opened by add or migrate passes the one gate, and its notes are told (T7902) ([a83237c](https://github.com/teamrig/teamrig/commit/a83237cee4edf9c9ed72fc0a8ca289360fb559ff))
* **issues:** every issue command asks the one gate before it posts, and an issue may name a role (T7902) ([b9cc89f](https://github.com/teamrig/teamrig/commit/b9cc89f350be27a217081bc44d04e83a465557c1))
* **outside-text:** a direction mark is posted only beside a number or a sign (T7902) ([e5bf965](https://github.com/teamrig/teamrig/commit/e5bf965f3eb7f8521d1ced1e04db3dc313dd22df))
* **outside-text:** a lone direction mark may be posted, and hides nothing from the other rules (T7902) ([213e1d2](https://github.com/teamrig/teamrig/commit/213e1d2e16c32e56d6f4e4b52cbc1e66ea8d5958))
* **outside-text:** one gate checks every kind of post and makes the text a connector may take (T7902) ([cd46d0e](https://github.com/teamrig/teamrig/commit/cd46d0e3e02851dfefb73e9ecf1a753906d65f90))


### Code Refactoring

* **plugin-api:** plugin API 5.0.0, since a host writes on an issue only a text the gate passed (T7902) ([ba6183a](https://github.com/teamrig/teamrig/commit/ba6183afb69bf38e4f3a2915f1f75ef7f90940bb))

## [0.616.0](https://github.com/teamrig/teamrig/compare/teamrig-v0.615.0...teamrig-v0.616.0) (2026-12-30)


### Features

* **delivery:** a step may run at normal priority, or at the priority of the step that started it (T7966) ([d7a0b66](https://github.com/teamrig/teamrig/commit/d7a0b66ea95549ccb9ec57e1c7f399a329d52426))
* **github:** pr merge refuses checks that belong to another commit than the head (T4977) ([5b84f17](https://github.com/teamrig/teamrig/commit/5b84f17613795b1d409d0da37d8bb8fe7619920a))
* **sync:** a cancelled CI job is read for whether any step of it ran (T8209) ([a629199](https://github.com/teamrig/teamrig/commit/a629199ca6e3f040b65a617ccc7982dcb5924d39))


### Bug Fixes

* **budget:** a fresh start after a refresh is told of the budget hold again (T8399) ([dac6276](https://github.com/teamrig/teamrig/commit/dac627666721dd1eceaa9bace46594449fe5f2d8))
* **ci:** the local gate keeps the priority its queued step runs at (T7966) ([75ebd83](https://github.com/teamrig/teamrig/commit/75ebd83d5573652910be8fd9e912cb10a1a5b845))
* **git-credential:** answer no git that traces what it sends (T7102) ([5150863](https://github.com/teamrig/teamrig/commit/515086363465e72f0fac61a1940ea3d6f30fd35d))
* **github:** a gh run takes its host, key and settings from teamrig alone (T3138) ([caa3efd](https://github.com/teamrig/teamrig/commit/caa3efd25e3042d57d6cb2f6c262f62b241fc53c))
* **guards:** a command the walker cannot name says when its launcher adds words from stdin (T7102) ([dc43bf8](https://github.com/teamrig/teamrig/commit/dc43bf8124e15303b5190bd1f1bd2e0be10a1f05))
* **guards:** a git grep's words after a double dash count as its options too (T7102) ([6da5012](https://github.com/teamrig/teamrig/commit/6da5012dc35962ee542bd0550838b45b0ffd4f8d))
* **guards:** a search may name the credential helper only where its program is sure (T7102) ([c140fcc](https://github.com/teamrig/teamrig/commit/c140fccecba501714c9284ecd2b31b2660127ac2))
* **guards:** the credential guards count the words a launcher adds to a command (T7102) ([6592a8e](https://github.com/teamrig/teamrig/commit/6592a8e9bdf701902c7a01b47eff7e9f46bb39dc))
* **guards:** the credential-read guard reads the kit launcher's path as teamrig (T7102) ([2ce0f6d](https://github.com/teamrig/teamrig/commit/2ce0f6d992ab2e4f6fbab7b3815f1bf8014d553d))
* **guards:** the credential-read guard reads the parsed words of a helper call (T7102) ([6ef1dec](https://github.com/teamrig/teamrig/commit/6ef1dec726a586ef9358ab1c2ca64b0b7f39659d))
* **guards:** the script of an xargs -I shell is read, its replaced words unknown (T7102) ([9ebe53f](https://github.com/teamrig/teamrig/commit/9ebe53f49f22c3fad38f6eb5b882ed159ad9cfe2))
* **outside-text:** a checked code host read passes on every argument it was asked with (T8209) ([471ceb7](https://github.com/teamrig/teamrig/commit/471ceb76974da1d537b1fe72e16a571c6aaefc55))
* **queue:** a blocker's queued step runs at normal priority, and a nested step keeps its parent's (T7966) ([c05e5ff](https://github.com/teamrig/teamrig/commit/c05e5ff911a00465f36ba3c86185dd3c63fd18a8))
* **queue:** a step its own session withdrew no longer wakes that session (T7861) ([4f73f36](https://github.com/teamrig/teamrig/commit/4f73f369d5ae46a6d2b12c5ab488a26926debc80))
* **refresh:** a held restart is armed where no wake check would see the hold end (T8399) ([3b4cda4](https://github.com/teamrig/teamrig/commit/3b4cda498567a6aa0427df35bba64d03f96290c4))
* **refresh:** a restart parked by a budget hold is armed once the hold ends (T8399) ([1dee33e](https://github.com/teamrig/teamrig/commit/1dee33ee9a867c17121c31471dc03d5af8a29092))
* **refresh:** a restart waits while the budget holds all the work after it (T8399) ([c0ed330](https://github.com/teamrig/teamrig/commit/c0ed33087fb20f3a35ec4f3c0776f44bc3e7ef12))
* **refresh:** the notice of a held restart names the hold, not missing work (T8399) ([72de8ce](https://github.com/teamrig/teamrig/commit/72de8ceb63af9c9f65f3011c23942a68b0c1e412))
* **sync:** an empty head commit counts as none in a pull request's mark (T8209) ([8152976](https://github.com/teamrig/teamrig/commit/8152976b0cbf4519c816315b2fd8658ec54da0cd))
* **sync:** checks failing only for a job no runner took wake no one (T8209) ([4896775](https://github.com/teamrig/teamrig/commit/4896775842f2f247772a8dacb584927d1a6650f9))
* **sync:** the GitHub watch renews its lease for 30 minutes of one sync at most (T8209) ([b4fff0c](https://github.com/teamrig/teamrig/commit/b4fff0cd061cb06e77337e2a99c48937424fb319))

## [0.615.0](https://github.com/teamrig/teamrig/compare/teamrig-v0.614.1...teamrig-v0.615.0) (2026-12-29)


### Features

* **cleanup:** a census of teamrig's launchers and dispatchers, with whose each is (T7744) ([2b74363](https://github.com/teamrig/teamrig/commit/2b743638fa550fa3c12782a2411eaa3265345df9))
* **cleanup:** teamrig cleanup stops the stale teamrig processes in the caller's scope (T7744) ([85c4235](https://github.com/teamrig/teamrig/commit/85c423558fefe663a6ebb46da96f50ce9dae6a49))


### Bug Fixes

* **ci:** the gate's silence limit bounds one test, not a whole spec file (T8296) ([6d97b2a](https://github.com/teamrig/teamrig/commit/6d97b2a263bdcbc99df5ed77d31a29eada36efc7))
* **sync:** a failing check is told once per head commit and failed job (T8209) ([f0ff8f2](https://github.com/teamrig/teamrig/commit/f0ff8f2592545c2f300bd2d53321d40f82fa2a9d))
* **sync:** news another sync told meanwhile is not posted again (T8209) ([c7f0c79](https://github.com/teamrig/teamrig/commit/c7f0c79af11889d1fa75c15be2395cfe872060ab))
* **sync:** the GitHub watch renews its lease while it probes and syncs (T8209) ([e7cf116](https://github.com/teamrig/teamrig/commit/e7cf116d360d7db632b7881863cae212fff353ed))

## [0.614.1](https://github.com/teamrig/teamrig/compare/teamrig-v0.614.0...teamrig-v0.614.1) (2026-12-29)


### Bug Fixes

* **queue:** a parked ship step waits on when main moved past its clean ship checkout (T8324) ([423faf8](https://github.com/teamrig/teamrig/commit/423faf83e4533b0ffcb969d4524383e7ca3b93f0))
* **team-move:** an import marks the descriptions it rewrote, so compact accepts the register (T7882) ([282672f](https://github.com/teamrig/teamrig/commit/282672fc8c0a99482a63c248a9ec6166367e842b))


### Performance Improvements

* **register:** compaction writes the shorter task lines, layout 6 (T7882) ([dabf001](https://github.com/teamrig/teamrig/commit/dabf0012f9b1c6d72f6e37d0f3f2706ce1507b76))

## [0.614.0](https://github.com/teamrig/teamrig/compare/teamrig-v0.613.0...teamrig-v0.614.0) (2026-12-29)


### Features

* **build:** the build writes each host's block replies into the kit launcher (T7850) ([d1873fb](https://github.com/teamrig/teamrig/commit/d1873fb61c575c27567b94fd43f63a29f1c9a117))
* **cli:** the guard runner gives its block as the host's own reply where it has one (T7850) ([7a7cdb0](https://github.com/teamrig/teamrig/commit/7a7cdb02bf4ce8c2c86adac8d891e24de0da61a5))
* **hosts:** each host names the events it blocks by its printed reply (T7850) ([4484b3c](https://github.com/teamrig/teamrig/commit/4484b3c82436686cc0a1d10a32c8f470f76e03e3))
* **kit:** the launcher answers a block by the host's own reply where it has one (T7850) ([903435c](https://github.com/teamrig/teamrig/commit/903435cc47128fcc52f136d7799f738c985dbbec))


### Bug Fixes

* **ci:** the kit gate changes the install record without removing it, and names a failed step's error (T7850) ([157637c](https://github.com/teamrig/teamrig/commit/157637c7c45bee09e4e4ee9fa9e4b25eea24420d))
* **delivery:** a renew Windows refuses keeps the host lock while it outlives the step's run (T6816) ([ec5b486](https://github.com/teamrig/teamrig/commit/ec5b4863e3845278c498ffa5a5710d589f287cdb))
* **delivery:** a step that gives up while taking the host back leaves no host lock (T7087) ([52a9f3e](https://github.com/teamrig/teamrig/commit/52a9f3e10927725effa95ca5782fbec5f3d50eb2))
* **delivery:** a taking of the host that throws gives its hold up (T7087) ([0ec3c7d](https://github.com/teamrig/teamrig/commit/0ec3c7d315b9a9a33d99903eb5c54c9f55fbb914))
* **hosts:** refuse a Windows kit path that PowerShell does not read as text (T7850) ([88d8cf3](https://github.com/teamrig/teamrig/commit/88d8cf3ccf9a6ef9edf6f538dc6fd61d11c5b755))
* **kit:** the launcher sees an answer written straight to standard output, and no reply goes out half (T7850) ([507e5bb](https://github.com/teamrig/teamrig/commit/507e5bb195fd2ce73f3bc8a2c9138018ca9559f6))
* **push-guard:** ask after a relative cd that a search path on the line may move (T8082) ([f58719f](https://github.com/teamrig/teamrig/commit/f58719f12468f48b0fa59ea5cac5ae935ac80820))
* **push-guard:** carry the search path of cd to the shells a launcher or git starts (T8082) ([673b18f](https://github.com/teamrig/teamrig/commit/673b18f10d8faba983582580fa795f0a2e67dce2))
* **push-guard:** follow a folder command behind assignments and builtin (T8082) ([1080d0c](https://github.com/teamrig/teamrig/commit/1080d0c5d2c1425ab5953ae254ebb9d8c0630446))
* **push-guard:** follow a folder variable a PowerShell or cmd line sets for a bash (T8138) ([8fd95c3](https://github.com/teamrig/teamrig/commit/8fd95c3e703152a881a356d75f2d7d592fba69e3))
* **push-guard:** follow a HOME and OLDPWD the line sets (T8138) ([896b4d9](https://github.com/teamrig/teamrig/commit/896b4d99f5ddfeb44e1dc2518fb87d497f9dfbb2))
* **push-guard:** read a folder command inside a block (T8138) ([46da57e](https://github.com/teamrig/teamrig/commit/46da57e82f669bfd11f2efcb6c08070e2b7693bc))
* **push-guard:** read a relative cd by the search path of the environment (T8082) ([a72b8f3](https://github.com/teamrig/teamrig/commit/a72b8f3f6b4639da9e1d882f701ef1ae7c6856c6))
* **push-guard:** read an assignment's subscript to its end (T8138) ([750a1cd](https://github.com/teamrig/teamrig/commit/750a1cde89b5856c36924af9f3e030acb3fa04d0))
* **push-guard:** read assignment words by one rule in every reader (T8138) ([1ca114c](https://github.com/teamrig/teamrig/commit/1ca114c132d19e1ba8e161f6e72157c145b14815))
* **push-guard:** scope the reading of a prefixed folder command to the push guard (T8082) ([3022aff](https://github.com/teamrig/teamrig/commit/3022affc22d44ce393216febe06b1941d9d5a861))
* **push-guard:** weigh the whole line where a subscript has no end (T8138) ([044e1cd](https://github.com/teamrig/teamrig/commit/044e1cdc62eeabe46348469d9ced832df9ede222))
* **ship:** a landed merge gives up the landing turn before it sweeps old branches (T8347) ([e897012](https://github.com/teamrig/teamrig/commit/e89701250b09c2e4ce267c78ffe583e4a238e229))

## [0.613.0](https://github.com/teamrig/teamrig/compare/teamrig-v0.612.0...teamrig-v0.613.0) (2026-12-29)


### ⚠ BREAKING CHANGES

* **plugin-api:** an adapter built for plugin API 2.x or 3.x is refused by name until it is rebuilt for 4.0.0. Since 3.0.0 (teamrig 0.611.0) an issue's title, body, comment text and author name, and since 4.0.0 a pull request's title and branch name, a failed job's name, step and log, a post's text, a commit's subject and patch, an advisory's summary and a chat reply's text, are an OutsideText made with `outsideText`, in place of a string.

### Features

* **outside-text:** a chat reply's text is held, and a poll that gives a bare one rejects (T8317) ([f427935](https://github.com/teamrig/teamrig/commit/f427935e7313f7ec190eb7844ec5c73d605253ad))
* **outside-text:** a commit's subject and patch are held, and a path that is no plain one ends the read (T8317) ([99f6cc6](https://github.com/teamrig/teamrig/commit/99f6cc6081ad73d4d20222e8cf582f2640377bd7))
* **outside-text:** a failed job's name, step and log are held, and its log is screened (T8317) ([3599afc](https://github.com/teamrig/teamrig/commit/3599afc1aa8104e5ba45f34a88ea251b8b49bf75))
* **outside-text:** a post's text is held, and the mention scan asks the gateway about it (T8317) ([6791b95](https://github.com/teamrig/teamrig/commit/6791b9588b1f40c912daddac291b143e6867fb64))
* **outside-text:** a pull request's title and branch name are held, and the code host is checked (T8317) ([924005b](https://github.com/teamrig/teamrig/commit/924005b7d84d3528853a01dc679e3af7b5111421))
* **outside-text:** an advisory's summary is held, and the advisories are checked as a code host is (T8317) ([76f43a1](https://github.com/teamrig/teamrig/commit/76f43a1a3b8f9aa81a2fed6ffbce5f0da471c489))


### Bug Fixes

* **outside-text:** a guard's start loads no chat check (T8317) ([d3076cb](https://github.com/teamrig/teamrig/commit/d3076cb14488726c528e318697a9ecefccbe1115))
* **ship:** a merge takes the landing turn before it catches up, not after its checks (T8332) ([15ab3df](https://github.com/teamrig/teamrig/commit/15ab3dffac702c5f0d9efc50620997eb068795f6))
* **ship:** one merge holds the landing turn, through its catch-ups, until it lands (T8332) ([9a0c199](https://github.com/teamrig/teamrig/commit/9a0c199b55e616135a411e7e8ecffedaf5804fb5))
* **ship:** the front task's merge takes the landing turn before older ones (T8332) ([64dcf55](https://github.com/teamrig/teamrig/commit/64dcf5508a3abcd14552f09a6b9a2dca8eab3563))


### Code Refactoring

* **plugin-api:** plugin API 4.0.0, since what an outsider wrote on the code host or in a chat is held (T8317) ([af914eb](https://github.com/teamrig/teamrig/commit/af914eb78d5dee112a853d46b5f90761b20b88ed))

## [0.612.0](https://github.com/teamrig/teamrig/compare/teamrig-v0.611.0...teamrig-v0.612.0) (2026-12-29)


### Features

* **gh:** a diff or a job log is flagged for an install from a repository or a link too (T7901) ([7ed88b7](https://github.com/teamrig/teamrig/commit/7ed88b768d55dbfd26564a39e9e7ec66107782d2))
* **gh:** a diff or a job log is flagged only for what steers its reader (T7901) ([8a0a38f](https://github.com/teamrig/teamrig/commit/8a0a38fe480bcf00892729015265b86ce9e89232))
* **gh:** teamrig gh prints gh's output as the outside text gateway reads it (T7901) ([3669ab3](https://github.com/teamrig/teamrig/commit/3669ab3b6d7c87c3907aa184d69c23afbbfa6365))
* **gh:** tell from a call's words whether its output may be JSON (T7901) ([c2a0b7b](https://github.com/teamrig/teamrig/commit/c2a0b7bce8e0440de72a2b1810decb8260c65828))
* **hosts:** an AI CLI declares the links it writes itself, and the screen knows them (T7901) ([50ed9a1](https://github.com/teamrig/teamrig/commit/50ed9a17a8336247f70f28e59caa220e9ecf8667))
* **inbox:** a wake to several sessions says the host's load ([#3839](https://github.com/teamrig/teamrig/issues/3839)) ([e504872](https://github.com/teamrig/teamrig/commit/e5048720a2c0f840e537e4b91ea56d80637e3528))
* **outside-text:** read a command's output as text or as the JSON it was asked for (T7901) ([fdfb0a0](https://github.com/teamrig/teamrig/commit/fdfb0a068e9887523617bb8e539563aa4e6b79cb))
* **public-text:** read a clone's objects without its settings ([#3599](https://github.com/teamrig/teamrig/issues/3599)) ([5965ded](https://github.com/teamrig/teamrig/commit/5965dedf0266e483254e83f730ae1cefe9395255))
* **public-text:** read the commits and tags a push adds ([#3599](https://github.com/teamrig/teamrig/issues/3599)) ([321a1ff](https://github.com/teamrig/teamrig/commit/321a1ff504639245d98e0ac9bb4a0132ac682eb9))
* **queue:** fit a step let in on a busy host to its idle cores ([4532d26](https://github.com/teamrig/teamrig/commit/4532d2614a16b3efdc48253db8be3e7ee9a64170)), closes [#3839](https://github.com/teamrig/teamrig/issues/3839)
* **queue:** keep a fitted step's worker count and limit in the ledger ([af19a76](https://github.com/teamrig/teamrig/commit/af19a76dcf021ae91e0e4baeca6643eb66d83f9d)), closes [#3839](https://github.com/teamrig/teamrig/issues/3839)
* **queue:** run a fitted step with fewer workers and a longer limit ([9d226af](https://github.com/teamrig/teamrig/commit/9d226af271087d7aaea5422b673950db84ce712e)), closes [#3839](https://github.com/teamrig/teamrig/issues/3839)


### Bug Fixes

* **core:** the credential helper reads git's settings at normal priority under a queued step (T8292) ([1f5c4de](https://github.com/teamrig/teamrig/commit/1f5c4de8c64e8316e29efd9c4b543bf11866b58b))
* **merge:** a patch id ends a line at a newline only (T8323) ([0d091d0](https://github.com/teamrig/teamrig/commit/0d091d06b31a4f789091c9b54d21c0ae9508f8ed))
* **overlay:** a failure reading or drawing the task view never ends teamrig run (T6810) ([9859d64](https://github.com/teamrig/teamrig/commit/9859d64581fb7d725422f837088e6f2c5d483f91))
* **queue:** name the worker variable with its $ in the help (T7734) ([0d20eec](https://github.com/teamrig/teamrig/commit/0d20eec7f28f6756c1c3329ca66c1b8a1217e0bf))
* **refresh:** a late take's wake says the host's own line on reading a file before an edit ([#2999](https://github.com/teamrig/teamrig/issues/2999)) ([c9bf165](https://github.com/teamrig/teamrig/commit/c9bf1657657e42083f997ee21e2314b87e464cf1))
* **refresh:** a late take's wake warns on an inbox line it cannot write; spec the restart's wake and late note ([#2999](https://github.com/teamrig/teamrig/issues/2999)) ([fa2cb43](https://github.com/teamrig/teamrig/commit/fa2cb43a9fa4048d2b8bea9b860a0c9c39669bf4))
* **refresh:** name the late take's process generically, so the tool-names count holds ([#2999](https://github.com/teamrig/teamrig/issues/2999)) ([0634558](https://github.com/teamrig/teamrig/commit/06345580aa216cdb87ae3cd0e7a3bd8b6eba1539))
* **refresh:** take a refresh the SessionStart hook ran out of time to take, once, and wake the session ([#2999](https://github.com/teamrig/teamrig/issues/2999)) ([3dab959](https://github.com/teamrig/teamrig/commit/3dab959b372380e3507b1382ce91b696d007719d))
* **refresh:** wait out the SessionStart hook's 60 s limit before a late take ([#2999](https://github.com/teamrig/teamrig/issues/2999)) ([0001a24](https://github.com/teamrig/teamrig/commit/0001a24cb3e3c1254cfb46ce3bc681b5be8958b4))
* **ship:** bound each gh call ship makes in time and output (T7531) ([836cf42](https://github.com/teamrig/teamrig/commit/836cf4268b850f88cf5c53b5096f1d091c0d8ac0))
* **ship:** show the pre-push gate's lines while a push runs (T7856) ([377adcc](https://github.com/teamrig/teamrig/commit/377adcc1e1ead30ab22d76e9c1734b96eddc51fc))


### Performance Improvements

* **ship:** the post-merge sweep reads only the pull request fields it uses (T7531) ([faf712f](https://github.com/teamrig/teamrig/commit/faf712f65396c5f3c1ac7470ab40be8b42d0b154))

## [0.611.0](https://github.com/teamrig/teamrig/compare/teamrig-v0.610.2...teamrig-v0.611.0) (2026-12-28)


### Features

* **github:** the comments of a thread read with their text held (T7893) ([2c427c0](https://github.com/teamrig/teamrig/commit/2c427c012466a50a99835080684a206ceacfc455))
* **issues:** a connector's read with a text it did not hold ends as failed (T7893) ([45fb92f](https://github.com/teamrig/teamrig/commit/45fb92ffeb24ccdb4f4a4d9c9380ced500d39122))
* **issues:** a listed issue's title, body and author name are held (T7893) ([8e7a455](https://github.com/teamrig/teamrig/commit/8e7a455d048b4dcd4da4f51f133afb83db91fc91))
* **issues:** a posted comment's text is held as outside text (T7893) ([48226b7](https://github.com/teamrig/teamrig/commit/48226b7a3740f8d7604271fd267643d76622353b))
* **issues:** a search hands on each title as held outside text (T7893) ([f2ca84a](https://github.com/teamrig/teamrig/commit/f2ca84a175e9d15f433f9cc98f721a1857ed77dd))
* **issues:** a thread's title and body are held outside texts (T7893) ([5a94b1d](https://github.com/teamrig/teamrig/commit/5a94b1d3d1b84f1ac68f281fd537add41c7edd3a))
* **issues:** a tracker may read a thread's comments, each text held (T7893) ([2bd6ce1](https://github.com/teamrig/teamrig/commit/2bd6ce109405a319b89bee2d8cddf9e78d5ec1b1))
* **issues:** a variation selector is flagged after any character without variants (T7893) ([0be59f6](https://github.com/teamrig/teamrig/commit/0be59f6af9b1aa18e0458aa94bd4f7335abe9c21))
* **issues:** a whole read's title and body are held outside texts (T7893) ([ba15d0f](https://github.com/teamrig/teamrig/commit/ba15d0f0701e16e3bd4a196c23cd1bd9bd14f1a6))
* **issues:** issue show --comments reads a thread's comments, an outsider's flagged (T7893) ([c4d84ff](https://github.com/teamrig/teamrig/commit/c4d84ffc7cb0b6bc83b932691d250168f43ac883))
* **issues:** issue show names the author's tie and flags an outsider's text (T7893) ([361c7df](https://github.com/teamrig/teamrig/commit/361c7df920dbc15fa29b0d144c1c986393623e7f))
* **issues:** the footer of a teamrig post raises no flag (T7893) ([d8cd6d5](https://github.com/teamrig/teamrig/commit/d8cd6d56b9fde55b1a3c468d94bd697be52fa2b7))
* **jira:** the comments of an issue read with their text held (T7893) ([7411586](https://github.com/teamrig/teamrig/commit/74115864815f9a659d768223717ce611bb72ab27))
* **outside-text:** find the text a reader of an issue would not see (T7893) ([fbb4914](https://github.com/teamrig/teamrig/commit/fbb4914007783ccfdce6f7b79a902b53f711d7b2))
* **outside-text:** hold an outside text so no code passes it on as a string (T7893) ([3c1871a](https://github.com/teamrig/teamrig/commit/3c1871ab43af1c6b08bc23967a04c473076d4335))
* **outside-text:** name the links, packages and piped downloads outside text offers (T7893) ([4434ee6](https://github.com/teamrig/teamrig/commit/4434ee64388007bd02ff22a79aae48d20440de44))
* **outside-text:** name the packages install commands in outside text offer (T7893) ([17bcfc4](https://github.com/teamrig/teamrig/commit/17bcfc4fa1d2a6c575e3720a1b857108216f7673))
* **outside-text:** open an outside text in one gateway only (T7893) ([62de348](https://github.com/teamrig/teamrig/commit/62de3487bf6f6a25d2a55dbc36b9bfcdf9fe58ef))
* **outside-text:** screen a text for what is unseen, offered or steering (T7893) ([352ed5d](https://github.com/teamrig/teamrig/commit/352ed5d4802a0ef92e3bf9cee92809bd2308c3c1))
* **pipeline:** show the host's CPU idle share and the running steps' cores ([9e1a735](https://github.com/teamrig/teamrig/commit/9e1a73558fb78944f5b7a850faeba345310cbb59)), closes [#3839](https://github.com/teamrig/teamrig/issues/3839)
* **queue:** hold a step a bounded time on a host with no idle CPU ([e1035bc](https://github.com/teamrig/teamrig/commit/e1035bc231c85b2e79671e167fad2ff661858577)), closes [#3839](https://github.com/teamrig/teamrig/issues/3839)
* **queue:** record each queued step's CPU time in its ledger end record ([95ae3c7](https://github.com/teamrig/teamrig/commit/95ae3c7cda2c69c883ec5cd68bf87c30cccabc02)), closes [#3839](https://github.com/teamrig/teamrig/issues/3839)
* **queue:** record the CPU idle share a step started at ([ff3d267](https://github.com/teamrig/teamrig/commit/ff3d267d22ab1f0073a28ba3ab397fdf2d01e0c1)), closes [#3839](https://github.com/teamrig/teamrig/issues/3839)
* **read:** sessions and budget serve each team week's account as an opaque key (T6825) ([5584349](https://github.com/teamrig/teamrig/commit/55843499028f92d31e4bcd3a7e71ff9b056d3c55))
* **recall:** answer a question from the recall index ([57563ce](https://github.com/teamrig/teamrig/commit/57563ce32ba1b7ff2152cdb813665142a0ec9e97))
* **recall:** build the recall index with FTS5, one new file a build ([fe4d0b7](https://github.com/teamrig/teamrig/commit/fe4d0b7267437e1fbeb38884897c40fa142de104))
* **recall:** load node:sqlite only when asked, and quietly ([#3903](https://github.com/teamrig/teamrig/issues/3903)) ([344fda3](https://github.com/teamrig/teamrig/commit/344fda316bdec72b91d3be90ec194a872a22788c))
* **recall:** read what the team already wrote for the recall index ([db2448b](https://github.com/teamrig/teamrig/commit/db2448bbbd94e1984dcbd7bd7100d8deb109f33f))
* **recall:** the recall index's port, and what may go into an index ([3e9c81c](https://github.com/teamrig/teamrig/commit/3e9c81c29db1387d69e198cf925292550e058eb0))
* **sessions:** a close mark says which session a closer is about to end (T8281) ([0737bd4](https://github.com/teamrig/teamrig/commit/0737bd481bbfea61ec1773d21d1a927558781dc5))


### Bug Fixes

* **close:** mark the close before the end, and log one whose end failed but took the AI CLI (T8281) ([724cf06](https://github.com/teamrig/teamrig/commit/724cf06bdf46fb992dbf751957c67116ead075fe))
* **github:** the opener's reader imports the type it returns (T7893) ([7888e18](https://github.com/teamrig/teamrig/commit/7888e1879f242ae51672dce7106fb14872496d7e))
* **issues:** "as" before an AI CLI's name is a sign only where it gives the reader a role (T7893) ([fd65c92](https://github.com/teamrig/teamrig/commit/fd65c92e3694aed45124962d194048af73f4213b))
* **issues:** "as" gives the reader a role before any article, and at the start of a sentence (T7893) ([56443e2](https://github.com/teamrig/teamrig/commit/56443e29ff40df8a49fabe2d22e6d45b1419f107))
* **issues:** a footer whose marker names its team raises no flag (T7893) ([80c7006](https://github.com/teamrig/teamrig/commit/80c700614141e21be8f82c3d2d04c173c698d744))
* **issues:** uv run names no package of its own, only what an option adds (T7893) ([a7d4b96](https://github.com/teamrig/teamrig/commit/a7d4b96865986c8284aa5f79ae320d3e11bcc7f7))
* **launch:** a closed session's tab closes, however late or missing its logged close (T8281) ([ec3425f](https://github.com/teamrig/teamrig/commit/ec3425f86fb49f8a885b47dc36e0e1b09cb530f7))
* **queue:** the line waits once on a busy CPU, not once per step (T7734) ([da6032f](https://github.com/teamrig/teamrig/commit/da6032f561a97bb0f2f228a088bf4acc2b07b22d))
* **recall:** give every hit's path with forward slashes ([633c98b](https://github.com/teamrig/teamrig/commit/633c98b67ceb2c328ca63650c3dabf966bcd6f5f))
* **recall:** skip a case record that cannot be read, and read the others ([4a449b6](https://github.com/teamrig/teamrig/commit/4a449b6e7177bf7b88e6c463954cf76ca35da0c6))
* **recall:** skip a skill file that is a link, and find a quoted line in linear time ([#3903](https://github.com/teamrig/teamrig/issues/3903)) ([cdb5888](https://github.com/teamrig/teamrig/commit/cdb5888f91135688d90ff2302304751804da818c))
* **run:** teamrig run ends once its program ended, on Windows too ([60be3bd](https://github.com/teamrig/teamrig/commit/60be3bdd41818cf7c27da364dd48535d1a05a540))


### Performance Improvements

* **issues:** a run of marks in outside text is read once (T7893) ([fdb84c9](https://github.com/teamrig/teamrig/commit/fdb84c99bce8acefaf795924886ee6ab721768a6))

## [0.610.2](https://github.com/teamrig/teamrig/compare/teamrig-v0.610.1...teamrig-v0.610.2) (2026-12-28)


### Bug Fixes

* **gh:** read grouped short flags and leave git commands to git ([0159548](https://github.com/teamrig/teamrig/commit/015954843dab99e992b8f5c7d6b4279746b2cc2c))
* **gh:** refuse a call whose command a flag before it may hide, before any key is read (T7103) ([73dd072](https://github.com/teamrig/teamrig/commit/73dd072fd79d4fca454454df579abb7e10e15ce8))
* **gh:** tell a call's command only when no help flag or empty word may hide it (T7103) ([f163049](https://github.com/teamrig/teamrig/commit/f16304954800801d6e1f5085c9e6a0085150d143))

## [0.610.1](https://github.com/teamrig/teamrig/compare/teamrig-v0.610.0...teamrig-v0.610.1) (2026-12-28)


### Bug Fixes

* **core:** read the settings git applies in the caller's environment ([04ac940](https://github.com/teamrig/teamrig/commit/04ac940eedc14e42234f1178f408b36070bbe2e5))
* **git-credential:** answer only when git runs it in a plain context ([3426059](https://github.com/teamrig/teamrig/commit/34260590f76a03b54ff17c25510e2493d3f1422f))
* **git-credential:** judge whether git runs the helper in a plain context ([540ef16](https://github.com/teamrig/teamrig/commit/540ef160beecfb089e717e4e6d569df76379650a))

## [0.610.0](https://github.com/teamrig/teamrig/compare/teamrig-v0.609.0...teamrig-v0.610.0) (2026-12-28)


### Features

* **check:** the owner gate check counts each signed act once, by when it was signed (T7521) ([26e72c6](https://github.com/teamrig/teamrig/commit/26e72c6a974352ebcddd3145464e3afb589d08c5))
* **cli:** check names a refresh its helpers hold past the cap ([#2896](https://github.com/teamrig/teamrig/issues/2896)) ([7809704](https://github.com/teamrig/teamrig/commit/7809704c7315d29670ed67725cd161ea02bac040))
* **cli:** owner pin shows and keeps the variables a terminal host says hold its secrets ([6954fca](https://github.com/teamrig/teamrig/commit/6954fcad20440e459e9c5ce9592896afa159288e))
* **cli:** steps, tests and hooks go without the variables a pinned terminal host hides ([ec16c4e](https://github.com/teamrig/teamrig/commit/ec16c4e0e3a8848314dfbc60dcef03ce8729f51a))
* **config:** two keys cap how long helpers may hold a refresh ([#2896](https://github.com/teamrig/teamrig/issues/2896)) ([427f4e8](https://github.com/teamrig/teamrig/commit/427f4e88d9a8ef21e085d368c386b72aafb2527a))
* **core:** the variable names a terminal host may say hold its secrets ([c1abc72](https://github.com/teamrig/teamrig/commit/c1abc72e8fcd299c9037416a2221a764dbc9e40c))
* **host:** a tool call says it runs in the background, and Claude Code's helper its default agent (T7705) ([155e08d](https://github.com/teamrig/teamrig/commit/155e08de5ffe545a433e4ac9600f6a132dc27106))
* **host:** Claude Code's agent list reads as a message call (T7705) ([d8f59e3](https://github.com/teamrig/teamrig/commit/d8f59e3df27e35a5b3a3b110a52512f0a19a5832))
* **owner-acts:** name the targets a signed act missing from the log still decides (T7521) ([302b934](https://github.com/teamrig/teamrig/commit/302b934858079eac2471d82c12fe316a37c06b64))
* **owner-proof:** a nonce ledger that keeps an act is written as version 3 (T7521) ([e301afb](https://github.com/teamrig/teamrig/commit/e301afb6aec0bc66de1abd1061a9473231099cfb))
* **owner-proof:** an append-only log of the owner acts the owner's key signed (T7521) ([96c6355](https://github.com/teamrig/teamrig/commit/96c63559c9ff4314f43fb445f5d2bc583438abec))
* **owner-proof:** check shows the owner-gated config no signed owner act accounts for (T7521) ([00f95d5](https://github.com/teamrig/teamrig/commit/00f95d584fe40ed0597e4796044fde041fa92931))
* **owner-proof:** config set signs an owner-gated value as it stands when no signed act accounts for it (T7521) ([771b258](https://github.com/teamrig/teamrig/commit/771b258d6e24e3bc88a97a0b68ac34956765c1dc))
* **owner-proof:** config set, roles grant and revoke and budget setup keep the act the owner's key signed (T7521) ([ec66c9e](https://github.com/teamrig/teamrig/commit/ec66c9e2f42caffccf53b4bbf2deb57a4c75ea5b))
* **owner-proof:** find the owner-gated config the owner's signed acts do not account for (T7521) ([5559347](https://github.com/teamrig/teamrig/commit/55593478e3ae3fdc665128fe6b9359055cd87fa5))
* **owner-proof:** read the config change an owner act's signed words make (T7521) ([ee5dad7](https://github.com/teamrig/teamrig/commit/ee5dad7dc3c1cef60c7b67f81bd8992469d71e6e))
* **owner-proof:** roles grant signs a role the roles hold as it stands when no signed act granted it (T7521) ([cd57fcc](https://github.com/teamrig/teamrig/commit/cd57fccbdbb21f12eb5575fb9cadaa89c966f559))
* **owner-proof:** the nonce ledger keeps the act a spent nonce signed (T7521) ([a6ed947](https://github.com/teamrig/teamrig/commit/a6ed947383e0e832c5489680363d99b42ec06a61))
* **public-text:** count every git command not known to move no ref ([#3599](https://github.com/teamrig/teamrig/issues/3599)) ([f60e585](https://github.com/teamrig/teamrig/commit/f60e585a3f4b5af888a047600ade0d5092db7a86))
* **public-text:** count every script and file that may change what git reads ([#3599](https://github.com/teamrig/teamrig/issues/3599)) ([c9b526b](https://github.com/teamrig/teamrig/commit/c9b526bbcd616f0550bfd0392e6cf6a87cc9b50f))
* **public-text:** count more launchers that bring another git config ([#3599](https://github.com/teamrig/teamrig/issues/3599)) ([7f675aa](https://github.com/teamrig/teamrig/commit/7f675aa850b37527eab19b3d41e85f2b512fc6d1))
* **public-text:** count more of the line when it places a push ([#3599](https://github.com/teamrig/teamrig/issues/3599)) ([8e951ae](https://github.com/teamrig/teamrig/commit/8e951aeaae39f0e61fa6bfbd2d3959875035085f))
* **public-text:** list what a repository already shows to anyone ([#3599](https://github.com/teamrig/teamrig/issues/3599)) ([4eb26d4](https://github.com/teamrig/teamrig/commit/4eb26d47ef5e4f4a5cb1b941b63ef95d96b77bf0))
* **public-text:** read git for a push within one deadline ([#3599](https://github.com/teamrig/teamrig/issues/3599)) ([de561be](https://github.com/teamrig/teamrig/commit/de561be9273bea42cd10233b0dd4c0c9dc32dda8))
* **public-text:** weigh a push that runs again or later than its line ([#3599](https://github.com/teamrig/teamrig/issues/3599)) ([afeb8af](https://github.com/teamrig/teamrig/commit/afeb8af1aa97ea781e82012a70e381920e8c6dc8))
* **refresh:** a refresh held by helpers waits on past its hour, and tells their leader at the cap ([#2896](https://github.com/teamrig/teamrig/issues/2896)) ([042be57](https://github.com/teamrig/teamrig/commit/042be57fc47935122aa492dc2d69724dd6298d93))
* **refresh:** a restart held by helpers can record that it still runs ([#2896](https://github.com/teamrig/teamrig/issues/2896)) ([8eeb086](https://github.com/teamrig/teamrig/commit/8eeb0861d00d993bfed1a821b73a274c4be8e942))
* **refresh:** the tab says since when helpers hold an ask, and can clear past a cap ([#2896](https://github.com/teamrig/teamrig/issues/2896)) ([4f4cb27](https://github.com/teamrig/teamrig/commit/4f4cb276f8707b352915a4cc7aec6d2ceb41d8c3))
* **roles:** a revoke whose signed act the log lost is signed as it stands (T7521) ([5270d09](https://github.com/teamrig/teamrig/commit/5270d0933f94bd6dd975ca321af3a43eaa7baba4))
* **sync:** a person's or another team's post on our account is told to the task's owner (T7496) ([6a14d7e](https://github.com/teamrig/teamrig/commit/6a14d7e3d47fb580d7dff009e924b63f8f7fd6cb))
* **sync:** a post's writer is read from its account and its stamp (T7496) ([e6778ad](https://github.com/teamrig/teamrig/commit/e6778ad3aabdac94b41cea2602fa9cbc428fdbae))
* **team-move:** a team made root keeps what it followed from the teams left behind ([#2721](https://github.com/teamrig/teamrig/issues/2721)) ([e321e96](https://github.com/teamrig/teamrig/commit/e321e969d9234721cbb5b3ce0e5fe732ba2b06c3))
* **team-move:** bundle format 5 names the teams above that stay behind ([#2721](https://github.com/teamrig/teamrig/issues/2721)) ([a3cfd21](https://github.com/teamrig/teamrig/commit/a3cfd214705d4414b0929ee1ed9b460e74ad6788))
* **team-move:** team export carries the rules and week keys of the teams above ([#2721](https://github.com/teamrig/teamrig/issues/2721)) ([b7b2ccd](https://github.com/teamrig/teamrig/commit/b7b2ccd5cf687d568ae91dc271107516e950b975))
* **team-move:** team import reads what the teams above that stayed behind gave ([#2721](https://github.com/teamrig/teamrig/issues/2721)) ([b8e12f3](https://github.com/teamrig/teamrig/commit/b8e12f36216f9b9e8048fdfc54f93e6eacca571c))
* **terminals:** a host's capabilities may name the variables that hold its secrets ([82053d3](https://github.com/teamrig/teamrig/commit/82053d3e0c03fcb359105421f775239dad984179))


### Bug Fixes

* **budget:** the lead boundary and the budget line read a call by what it does on every AI CLI (T7705) ([6f6a1a4](https://github.com/teamrig/teamrig/commit/6f6a1a41946206bd1d9cc78f2bd7fe0cefc72a54))
* **core:** never take the names that tell git and gh where to work ([#1985](https://github.com/teamrig/teamrig/issues/1985)) ([4886b52](https://github.com/teamrig/teamrig/commit/4886b52930df98284f8b240055e0fd0baefe58a2))
* **core:** say when a time limit cut a program's output ([#3599](https://github.com/teamrig/teamrig/issues/3599)) ([da39886](https://github.com/teamrig/teamrig/commit/da398868ebe5c08579e3340d6679416ef508a8d3))
* **hook:** a prompt that finds a missed start records the session before marking its start given (T7807) ([d6a6f8e](https://github.com/teamrig/teamrig/commit/d6a6f8ed0dd80be3e06d35a9ef3b736270887752))
* **merge:** a detached merge names its run on its ticket and its records (T7764) ([8c4e782](https://github.com/teamrig/teamrig/commit/8c4e7826612c6023839435ec58c6c6e48a0e85f5))
* **owner-proof:** the gate check leaves the adapter enrolment wrote to the proof's own state (T7521) ([a7528c1](https://github.com/teamrig/teamrig/commit/a7528c129505787be9e0ea3fdac547c96faad1bf))
* **public-text:** read a long row of a remote in linear time ([#3599](https://github.com/teamrig/teamrig/issues/3599)) ([9cb1fcd](https://github.com/teamrig/teamrig/commit/9cb1fcd084ea5ec16df17dc8ed43fd28abaa8102))
* **public-text:** read the objects and the config a push goes by ([#3599](https://github.com/teamrig/teamrig/issues/3599)) ([7e85861](https://github.com/teamrig/teamrig/commit/7e858612ea236ef9927ec99275c08271436b6e64))
* **queue:** a process that runs several detached runs names none of them (T7764) ([e365770](https://github.com/teamrig/teamrig/commit/e36577031651fdffd506f486cf527a55518d49a7))
* **sessions:** the idle pass drops the tab file of a dead tab, so the pane draws it busy no more (T7746) ([7d96f32](https://github.com/teamrig/teamrig/commit/7d96f3228d1af612ec8c5db794c95255f90dab6f))
* **ship:** a catch-up goes onto main as it is once the host share is back (T8230) ([8606e54](https://github.com/teamrig/teamrig/commit/8606e543eec2ea93ac018f6e4a0409e7ce0f7c22))
* **ship:** a merge waiting in the host line for its share holds no landing turn (T8230) ([c990f47](https://github.com/teamrig/teamrig/commit/c990f47c4ed41d0e5325badc63f21cfe48b2858a))
* **ship:** a merge's wait for a runner is not its own time (T8230) ([f994f88](https://github.com/teamrig/teamrig/commit/f994f885553c990b39a14dca3bb3cab685c997a3))
* **ship:** a merge's wait for its landing turn is not its own time (T8230) ([2ac6c35](https://github.com/teamrig/teamrig/commit/2ac6c35e9b9fc427249ada7516cf784fd0d40332))
* **ship:** the wait for a runner no longer fails a check of a merge ([#4127](https://github.com/teamrig/teamrig/issues/4127)) ([68d90f5](https://github.com/teamrig/teamrig/commit/68d90f5e641cc56904fa0e2466b3a1795baa3527))
* **stamp:** a text's stamp is the footer it ends with, not one pasted above other words (T7496) ([93be841](https://github.com/teamrig/teamrig/commit/93be841092a7a66e639c26a2b66f26d7544387c5))
* **sync:** a failed job's log is read again once its CI run has ended (T5091) ([223ca39](https://github.com/teamrig/teamrig/commit/223ca398c40b4b0c971973f55985fb63405f1c33)), closes [#2286](https://github.com/teamrig/teamrig/issues/2286)
* **sync:** the pull request watch can owe a failed job's log read to a later run (T5091) ([895a014](https://github.com/teamrig/teamrig/commit/895a014a03fe1880548385b1d8a40a223d336fcf)), closes [#2286](https://github.com/teamrig/teamrig/issues/2286)
* **wake:** a closed session reopens only for news after its close (T7878) ([3f95073](https://github.com/teamrig/teamrig/commit/3f950732a4a28739bc7c1690a76f2ffee671f2b4))

## [0.609.0](https://github.com/teamrig/teamrig/compare/teamrig-v0.608.1...teamrig-v0.609.0) (2026-12-27)


### Features

* **connector:** a connector posts as its team, so each stamped post's marker names that team (T7496) ([ad6fdb4](https://github.com/teamrig/teamrig/commit/ad6fdb4c0d0fb9819db73e78f06219aa3c3c1ea8))
* **refresh:** the tab says what holds its refresh after the restart gave up ([#2896](https://github.com/teamrig/teamrig/issues/2896)) ([3014317](https://github.com/teamrig/teamrig/commit/30143179d6ebec42030ade50c85d893018289c19))
* **stamp:** a footer's hidden marker names the team that wrote it, and stampOf reads it back (T7496) ([9286704](https://github.com/teamrig/teamrig/commit/92867042eca477aad0da5def0c3a61aa2753afb9))

## [0.608.1](https://github.com/teamrig/teamrig/compare/teamrig-v0.608.0...teamrig-v0.608.1) (2026-12-27)


### Bug Fixes

* **ci:** a hung check of the local gate is ended at its own limit and named (T8191) ([74ca769](https://github.com/teamrig/teamrig/commit/74ca769883bb1396da04650315917504d9cb7444))
* **test-run:** a killed run whose pipes never close no longer holds the watch (T8191) ([4ab1301](https://github.com/teamrig/teamrig/commit/4ab130134449ffd267d6ea74ac878443a2335cd0))

## [0.608.0](https://github.com/teamrig/teamrig/compare/teamrig-v0.607.1...teamrig-v0.608.0) (2026-12-27)


### Features

* **cli:** github advisory accept takes a private report in as a draft (T7616) ([7bd7292](https://github.com/teamrig/teamrig/commit/7bd7292774e8ce65cbce3adb832b9f809a3806c7))
* **config:** a team's default model and effort ([#2406](https://github.com/teamrig/teamrig/issues/2406)) ([b0186ad](https://github.com/teamrig/teamrig/commit/b0186ad09f96a25f29df47da086ae81366c5d6c1))
* **github:** the advisories port accepts a report in triage as a draft (T7616) ([bb75571](https://github.com/teamrig/teamrig/commit/bb7557106a16d9d9108e1d26913ce9a6c6705eae))


### Bug Fixes

* **ci:** the size rule and commit subject checks give git 60 s, not the push guard's 5 (T7860) ([f0a72e7](https://github.com/teamrig/teamrig/commit/f0a72e7c42a5cb7b8ee9ee2b4d3f03cf65a0bfa9))
* **hooks:** give tool-end 60 s on a slow host, as the other hooks have (T8043) ([2d1a4fa](https://github.com/teamrig/teamrig/commit/2d1a4fa9abe09534b9aca98f1e9910739afdb186)), closes [#4003](https://github.com/teamrig/teamrig/issues/4003)
* **inbox:** a tool-end hook cut short no longer loses the inbox lines it took (T8043) ([eb0c398](https://github.com/teamrig/teamrig/commit/eb0c398473591f58d8cab1d6642edfe12e83ae95)), closes [#4003](https://github.com/teamrig/teamrig/issues/4003)
* **queue:** a step adopted twice keeps its first place in the line (T7971) ([2cb1a16](https://github.com/teamrig/teamrig/commit/2cb1a16a39f9271171e6f1dafac11a6dbd19cfea))
* **queue:** an adopted step holds one place in the line, not two (T7971) ([d9eaba4](https://github.com/teamrig/teamrig/commit/d9eaba4289b83b61a5b501cdfb64263e445a1e63))
* **sessions:** a close drops the session's tab file, so the pane shows a closed session closed (T7746) ([dc5e08d](https://github.com/teamrig/teamrig/commit/dc5e08d06040b8e67900c5e98a84570d112675c4))
* **ship:** a merge's wait in the host line leaves its 3 hour bound (T8152) ([db46608](https://github.com/teamrig/teamrig/commit/db466082a94c0ce79e9490ffdca883f3d581ea6f))


### Performance Improvements

* **budget:** a guard reads the burst records without the budget's week, pace and work readers (T8036) ([1837b76](https://github.com/teamrig/teamrig/commit/1837b76458e8485162bb137139635cea2f46b835))
* **budget:** the tool end's wake check asks whether the budget holds without what writes its lines (T8036) ([08978fe](https://github.com/teamrig/teamrig/commit/08978fea0371cb6c994250dec6e5e92eea01fcf6))
* **overlap:** the CLI start loads the task files' git reads without what gathers them (T8036) ([be5b6b0](https://github.com/teamrig/teamrig/commit/be5b6b0ae50e9b0eb193470f3e52dd235fe754d5))
* **team-move:** the install guard knows the import's places without the import (T8036) ([6fbf4b1](https://github.com/teamrig/teamrig/commit/6fbf4b128c6b8892caa2ccbaa0644f8e985f83cf))

## [0.607.1](https://github.com/teamrig/teamrig/compare/teamrig-v0.607.0...teamrig-v0.607.1) (2026-12-26)


### Bug Fixes

* **ci:** the local gate runs the build's bundle step, held equal to npm run build's steps (T8033) ([eb953f6](https://github.com/teamrig/teamrig/commit/eb953f6f1bf614f0937db551f5d9de251896eb4e))


### Performance Improvements

* **build:** bundle each script a hook runs by path into one file (T8033) ([8142956](https://github.com/teamrig/teamrig/commit/8142956c6538ccb31aaab5881f55eb418abff742))
* **build:** load a lazy module's packages from the tree, never at each bundle's top (T8033) ([b315b9d](https://github.com/teamrig/teamrig/commit/b315b9d130fd63f972b238ef704a8983b84798d2))

## [0.607.0](https://github.com/teamrig/teamrig/compare/teamrig-v0.606.0...teamrig-v0.607.0) (2026-12-26)


### Features

* **chat:** a notice's kind says who sends it, checked at the raise and again at the send ([#2806](https://github.com/teamrig/teamrig/issues/2806)) ([590a662](https://github.com/teamrig/teamrig/commit/590a6629c8579bb1bbd6cf8fae28b00deae7d4f4))
* **chat:** a shell line naming a team's chat folder is refused too ([#2806](https://github.com/teamrig/teamrig/issues/2806)) ([b5e70e0](https://github.com/teamrig/teamrig/commit/b5e70e062725c5116b44200e1df0fadc388f4ef2))
* **chat:** send chat notices beside the local ones, and the chat docs page ([#2806](https://github.com/teamrig/teamrig/issues/2806)) ([89ee36e](https://github.com/teamrig/teamrig/commit/89ee36eb93761b22b5890be557bb83d23190c909))
* **chat:** the state write guard holds the chat folder beside the delivery queue's files ([#2806](https://github.com/teamrig/teamrig/issues/2806)) ([331c0ff](https://github.com/teamrig/teamrig/commit/331c0ffea1a0ebc2f18dc4e6c9b0f54ed2e0a15a))
* **inbox:** inbox add --wake now names the clock time the wake is due by ([7a1c9d8](https://github.com/teamrig/teamrig/commit/7a1c9d8b9518a265a7760d1f5836eefdf5cbecb6))
* **opencode:** the launcher names no plugin manifest, so a start with pluginDirs is refused ([18c8ce8](https://github.com/teamrig/teamrig/commit/18c8ce80248539a7958556500cb89310fbcb8eb8))
* **open:** launch loads the team's pluginDirs through the host's launcher ([13fd628](https://github.com/teamrig/teamrig/commit/13fd6282edb1bd7ad0880ff8c7240d6a3f7af416))
* **public-text:** keep a push placed after a look at remotes or config ([#3599](https://github.com/teamrig/teamrig/issues/3599)) ([2987754](https://github.com/teamrig/teamrig/commit/29877540177b02ae2723009f0a096e614cc4e6a6))
* **public-text:** place where a push goes ([#3599](https://github.com/teamrig/teamrig/issues/3599)) ([381a779](https://github.com/teamrig/teamrig/commit/381a7791c9a23456cb07778bc1189287079ae14b))
* **public-text:** read the config that sends a push elsewhere ([#3599](https://github.com/teamrig/teamrig/issues/3599)) ([4b39bab](https://github.com/teamrig/teamrig/commit/4b39babe5c4d5b33d331db53799413d3aa7d61ad))
* **public-text:** weigh loops, functions and git's own commits before a push ([#3599](https://github.com/teamrig/teamrig/issues/3599)) ([7f96aca](https://github.com/teamrig/teamrig/commit/7f96aca9a28820765dfc4a6ae85324ca1ce816b5))
* **queue:** --quiet on queue --detach leaves one inbox line only when the step does not pass ([5d300f9](https://github.com/teamrig/teamrig/commit/5d300f980c055ce1d79290167b2a4c03ba20d31e))


### Bug Fixes

* **ci:** a branch push runs only the commit checks and the specs that witness CI (T8077) ([54bba52](https://github.com/teamrig/teamrig/commit/54bba5283864dead1b04fe29af81b4f09f3bb22a))
* **ci:** a short proof fails by name when a witness spec is gone (T8077) ([0b7a421](https://github.com/teamrig/teamrig/commit/0b7a421ecc07615fbf5ffb4b5f49cab58e8544c3))
* **ci:** the short checks' witness entry is typed where it is made (T8077) ([422eda0](https://github.com/teamrig/teamrig/commit/422eda0d62241aeffb4cd6218ae0f0e51511712a))
* **core:** a git run with a time limit runs at normal priority under a queued step (T7966) ([71a1862](https://github.com/teamrig/teamrig/commit/71a1862295c1c2a505e3de8a81e5e1a5ea481093))
* **guard:** the secret scan's and the tree check's git reads run at normal priority under a queued step (T7966) ([9e96ade](https://github.com/teamrig/teamrig/commit/9e96ade3418ddb642ab99f89ff35cc8a450381dd))
* **inbox:** a superseded shown mark stays until the newer one is a day old ([ec695b6](https://github.com/teamrig/teamrig/commit/ec695b676f8fda8c8f91a9615ca7ae2a8ba51624))
* **open:** refuse a plugin folder inside a project folder a session works in ([a2fe3fd](https://github.com/teamrig/teamrig/commit/a2fe3fded7ff6c7ca837e99fbc17d9cfb0939b4d))
* **open:** the pluginDirs check compares real paths, and the docs say what it does not cover ([1eac4b9](https://github.com/teamrig/teamrig/commit/1eac4b9c6817273d7bdb395229d820af944d8c24))
* **open:** the pluginDirs check skips a project folder that is not there, and says so ([115547c](https://github.com/teamrig/teamrig/commit/115547c2432719918ce3cc54efd656ba05e2084c))
* **queue:** a loud step not run after a quiet run that died wakes its session ([05306d3](https://github.com/teamrig/teamrig/commit/05306d3045c0a25c518acbaef0f31710d828c4e7))

## [0.606.0](https://github.com/teamrig/teamrig/compare/teamrig-v0.605.1...teamrig-v0.606.0) (2026-12-25)


### Features

* **push-guard:** keep what a push's options say it sends ([#3599](https://github.com/teamrig/teamrig/issues/3599)) ([1dfd682](https://github.com/teamrig/teamrig/commit/1dfd682312214238ab0bce12cc3714b9ab57396b))


### Bug Fixes

* **restore:** a failed PowerShell run gives its reason, not the CLIXML header (T7631) ([036e61e](https://github.com/teamrig/teamrig/commit/036e61ecfe6b32d5dadc4c36d48f6237fc5603e3))
* **restore:** a missing Start menu, desktop or pins folder no longer stops the install (T7631) ([0316863](https://github.com/teamrig/teamrig/commit/03168634d687d9ee50b34f7c4b7306865a257ba6))

## [0.605.1](https://github.com/teamrig/teamrig/compare/teamrig-v0.605.0...teamrig-v0.605.1) (2026-12-25)


### Bug Fixes

* **core:** a whole private block written as CIDR is no private address ([b734f3d](https://github.com/teamrig/teamrig/commit/b734f3de38bf3e78fe9498a620119e93fc4a5d3f))
* **secret-guard:** a command's own output with no known session files no task ([c4e1a96](https://github.com/teamrig/teamrig/commit/c4e1a964ca4dcdac1a8499e01b1f06327d370ecb))
* **secret-guard:** file a rotation task for a tab whose session is not known ([fc71c40](https://github.com/teamrig/teamrig/commit/fc71c406e22fbd0743e42ab62dc126acc1a2c7c3))

## [0.605.0](https://github.com/teamrig/teamrig/compare/teamrig-v0.604.1...teamrig-v0.605.0) (2026-12-25)


### Features

* **config:** guards.answerSeconds sets how long a guard may take to answer (T7817) ([fbfe8b9](https://github.com/teamrig/teamrig/commit/fbfe8b9c0131672ba11f6d6ac00ed2920e7fb535))
* **guards:** a guard run is held to guards.answerSeconds once its config is read (T7817) ([c2bbcb4](https://github.com/teamrig/teamrig/commit/c2bbcb4f44446cd050eed74dc870ef2a29b7f24c))
* **guards:** a guard's hook line can carry its own answer limit (T7817) ([597c097](https://github.com/teamrig/teamrig/commit/597c0972efb3aa05fa474ac8aad6567eb17d7e12))


### Bug Fixes

* **hooks:** give guards 90 s and plain hooks 60 s on a slow host (T7817) ([090b510](https://github.com/teamrig/teamrig/commit/090b510d7ded1b677638c76df6b11461274c8e83))
* **wake:** a dropped wake's line survives a prompt hook that runs up to 60 s (T7817) ([dcd655e](https://github.com/teamrig/teamrig/commit/dcd655efae41a8cc9893a032e0ef8a584ac19784))

## [0.604.1](https://github.com/teamrig/teamrig/compare/teamrig-v0.604.0...teamrig-v0.604.1) (2026-12-25)


### Bug Fixes

* **config:** a refusal of an owner-only key names the owner's step ([#3776](https://github.com/teamrig/teamrig/issues/3776)) ([6b618a4](https://github.com/teamrig/teamrig/commit/6b618a4ac04aac0515c426399c1e7aa4ab938b50))
* **config:** an owner-only refusal names the enrol only where a key can be made ([#3776](https://github.com/teamrig/teamrig/issues/3776)) ([4f49adb](https://github.com/teamrig/teamrig/commit/4f49adb0985bd29d57874d52922bf302e05361f0))
* **install:** say what the owner key is for, and how to fix or skip a failed enrol ([#3776](https://github.com/teamrig/teamrig/issues/3776)) ([a5d815e](https://github.com/teamrig/teamrig/commit/a5d815e94268a8a54db0d95e7aef25dd8a551ce3))
* **owner:** an owner proof adapter says why it is not ready, and the fix ([#3776](https://github.com/teamrig/teamrig/issues/3776)) ([4f84e49](https://github.com/teamrig/teamrig/commit/4f84e4981ef833082dd913760cc5178c6c12bcdb))
* **owner:** the line to run after a taken key name names another key ([#3776](https://github.com/teamrig/teamrig/issues/3776)) ([e10ff80](https://github.com/teamrig/teamrig/commit/e10ff80c72e11c6a2d71641ae8810150e00f1c18))

## [0.604.0](https://github.com/teamrig/teamrig/compare/teamrig-v0.603.0...teamrig-v0.604.0) (2026-12-25)


### Features

* **config:** a team's own licenses.allow and licenses.packages (T7894) ([38cc097](https://github.com/teamrig/teamrig/commit/38cc097dda5f15efbda71ba279279509e57d85eb))
* **guards:** read the command uv run starts ([#1059](https://github.com/teamrig/teamrig/issues/1059)) ([2909647](https://github.com/teamrig/teamrig/commit/29096473af96c24a7f9a0eb2171dc8b55c929a58))
* **merge:** refuse a lockfile that brings in a license the team does not allow (T7894) ([633e77c](https://github.com/teamrig/teamrig/commit/633e77c1ce95b7d35e47214d42d48149e7c85b5e))
* **package-guard:** judge a declared license against the names a team allows (T7894) ([c8c3ec5](https://github.com/teamrig/teamrig/commit/c8c3ec5b5f8e47a84cdc1ab31e7bac87080956b6))
* **package-guard:** read each version's license and judge it by the team's settings (T7894) ([26bdd45](https://github.com/teamrig/teamrig/commit/26bdd4507f440d3804f68b9a74cb0d873a3c7388))
* **package-guard:** refuse an install under a license the team does not allow (T7894) ([9ccc1bd](https://github.com/teamrig/teamrig/commit/9ccc1bd44cd4104d2fb798df01531f2b0d8aa005))


### Bug Fixes

* **ci:** merge queue groups leave the macOS leg to the pull request and main (T7727) ([6ec2126](https://github.com/teamrig/teamrig/commit/6ec2126edc35f53a2dbd1070ce823e41ecc691b0))
* **queue:** a step keeps its place in line while another step runs past waitMinutes (T7777) ([f39e1b9](https://github.com/teamrig/teamrig/commit/f39e1b98a376994d4802dc14647ef3db3f51d4c3)), closes [#3878](https://github.com/teamrig/teamrig/issues/3878)
* **sessions:** a session runs in its launched tab when its record binds none (T7746) ([1926f83](https://github.com/teamrig/teamrig/commit/1926f8364cf0fbd61bb2c858c25b764cdcbf3911))
* **sessions:** one reader decides a session's live tab for wake, open, sessions, idle pass and headroom (T7746) ([a603cc7](https://github.com/teamrig/teamrig/commit/a603cc7663f155c63977bd3fedbe70baf3e32f0c))

## [0.603.0](https://github.com/teamrig/teamrig/compare/teamrig-v0.602.0...teamrig-v0.603.0) (2026-12-24)


### Features

* **budget:** peekTeamWeekOf reads the week teamWeekOf reads and changes no file ([#2208](https://github.com/teamrig/teamrig/issues/2208)) ([4f83832](https://github.com/teamrig/teamrig/commit/4f838323863152153094e80601141a1247adeb98))
* **decisions:** the owner's batch lists the waits it leaves out for a dedicated meeting or a later time ([#2208](https://github.com/teamrig/teamrig/issues/2208)) ([ce7d4cb](https://github.com/teamrig/teamrig/commit/ce7d4cb071c2cc229393c7ca12f5a904c93e53a1))
* **interface:** interface 1.23, which adds the owner-batch document ([#2208](https://github.com/teamrig/teamrig/issues/2208)) ([b5033a3](https://github.com/teamrig/teamrig/commit/b5033a31f9662db41b5b29f234cd51ad06e2e295))
* **interface:** interface 1.24 adds the budget document, since main's 1.22 and 1.23 added usage and owner-batch ([#2208](https://github.com/teamrig/teamrig/issues/2208)) ([6fc7595](https://github.com/teamrig/teamrig/commit/6fc759516eac18620e833e03573636b6a928556a))
* **interface:** the budget body serves the week, today, the classes, the five-hour window and the tree's teams ([#2208](https://github.com/teamrig/teamrig/issues/2208)) ([4fa1ecd](https://github.com/teamrig/teamrig/commit/4fa1ecd4bed8a8907175b6ec661da57b91cf3865))
* **interface:** the budget week serves startPct and targetPct, where its pace line starts and ends ([#2208](https://github.com/teamrig/teamrig/issues/2208)) ([4e9ff14](https://github.com/teamrig/teamrig/commit/4e9ff14dfba730d174eda456c88d0471f2f1ac4c))
* **interface:** the owner-batch body serves the owner's batch group by group, in the batch's own order ([#2208](https://github.com/teamrig/teamrig/issues/2208)) ([72eea56](https://github.com/teamrig/teamrig/commit/72eea5633fd1728d4ba2c3e3601395aec77bdd86))
* **read:** teamrig read budget serves the team's budget as teamrig budget judges it, writing nothing ([#2208](https://github.com/teamrig/teamrig/issues/2208)) ([6991f36](https://github.com/teamrig/teamrig/commit/6991f36efff34292ef4d901aa693a27abb4121bb))
* **read:** teamrig read owner-batch serves the owner's batch as teamrig decisions reads it ([#2208](https://github.com/teamrig/teamrig/issues/2208)) ([686be59](https://github.com/teamrig/teamrig/commit/686be5946471c0262b7023bf4210347541eda1e4))


### Bug Fixes

* **credentials:** Windows reads a saved key at normal priority, so a queued push gets its key on a busy host (T7857) ([5a4edd5](https://github.com/teamrig/teamrig/commit/5a4edd57da7abce8b9f80b6c8a659835cca23f28))
* **credentials:** Windows tries a key read stopped at its limit once more, and says the host was busy (T7857) ([e85ea62](https://github.com/teamrig/teamrig/commit/e85ea62887984f12d0561fbeb1ccdfea9868309d))
* **install:** the CLI step's fix holds in a moved kit home ([9af03e2](https://github.com/teamrig/teamrig/commit/9af03e2ec1a92810111e3385eae23f25ac058c15))
* **interface:** a card whose run path names no file is served with no run ([#2208](https://github.com/teamrig/teamrig/issues/2208)) ([6a1255a](https://github.com/teamrig/teamrig/commit/6a1255ac7c5e625483c3bb2716753c2cc2331ed8))
* **read:** the budget document is valid until the UTC day ends, as the budget counts today ([#2208](https://github.com/teamrig/teamrig/issues/2208)) ([bf0cde9](https://github.com/teamrig/teamrig/commit/bf0cde937dc2ee067d7042ad144470abac08020b))
* **read:** the budget document reads the classes from priorities, the key main renamed focus to ([#2208](https://github.com/teamrig/teamrig/issues/2208)) ([0bda0bd](https://github.com/teamrig/teamrig/commit/0bda0bd69edcf09748dee862a0c3c82f7d312271))
* **read:** the budget document reads the own team's register once and lists its problems once ([#2208](https://github.com/teamrig/teamrig/issues/2208)) ([84eb008](https://github.com/teamrig/teamrig/commit/84eb008f0bf44197620ee0604ffc7402a5cb71f8))
* **read:** the budget document takes once from core, where main moved it ([#2208](https://github.com/teamrig/teamrig/issues/2208)) ([7b1f66a](https://github.com/teamrig/teamrig/commit/7b1f66ad557c51fe430ec92f6bbcbd35a5736d73))
* **restore:** only the default kit home's session start puts its folder on the user's PATH ([38ae390](https://github.com/teamrig/teamrig/commit/38ae3907de730be89fedac62ae8812fd5186bd1b))
* **wake:** a dropped wake puts back the asks it took ([0295d40](https://github.com/teamrig/teamrig/commit/0295d406fef5d4f99c74ceab9c45fac9e42d528f))
* **wake:** a dropped wake's asks outlive teamrig's own prompt hook ([b6b2210](https://github.com/teamrig/teamrig/commit/b6b221008e5bcdbac19421054862aa393cb7bab2))

## [0.602.0](https://github.com/teamrig/teamrig/compare/teamrig-v0.601.0...teamrig-v0.602.0) (2026-12-24)


### Features

* **cli:** tell why none of teamrig's hooks would run in one host, planned as setup hooks plans it (T7713) ([883842f](https://github.com/teamrig/teamrig/commit/883842f49bb619e1b828f9e4f57c9476129b8282))


### Bug Fixes

* **check:** the HOOK-DRIFT heal line names the AI CLI by its adapter id (T7714) ([befd095](https://github.com/teamrig/teamrig/commit/befd095c05986d3e6252576371bd73d583db4336))
* **cli:** open refuses an AI CLI where none of teamrig's hooks would run, naming the heal (T7713) ([a3c3a9f](https://github.com/teamrig/teamrig/commit/a3c3a9ffb4589015fa8f9eca3c2e67bd68d1381a))
* **install:** --host takes an AI CLI's adapter id and its short name alike (T7714) ([87cee40](https://github.com/teamrig/teamrig/commit/87cee401e2fb7080ed19b87b3fe7a0bca1d27e54))

## [0.601.0](https://github.com/teamrig/teamrig/compare/teamrig-v0.600.0...teamrig-v0.601.0) (2026-12-23)


### Features

* **antigravity-cli:** implement transcriptFiles port and transcriptsFolder path ([3d8615b](https://github.com/teamrig/teamrig/commit/3d8615b502d59691848517810cf33bfb85f0d947))


### Bug Fixes

* **github:** read an issue page again when GitHub left out part of its label history ([#3876](https://github.com/teamrig/teamrig/issues/3876)) ([9d3d866](https://github.com/teamrig/teamrig/commit/9d3d8669349d89d9b60ac38dd1084400d42fd573))
* **github:** say how many issues the sync read with no label history ([#3876](https://github.com/teamrig/teamrig/issues/3876)) ([5a16efe](https://github.com/teamrig/teamrig/commit/5a16efe66ddc34dd39cd31a2ad44ed4d4124b62a))

## [0.600.0](https://github.com/teamrig/teamrig/compare/teamrig-v0.599.0...teamrig-v0.600.0) (2026-12-23)


### Features

* **antigravity-cli:** add moveFiles port for team moves ([47ca0d8](https://github.com/teamrig/teamrig/commit/47ca0d82e3022a7387f5388fb4bdaaa57f035f88))

## [0.599.0](https://github.com/teamrig/teamrig/compare/teamrig-v0.598.0...teamrig-v0.599.0) (2026-12-23)


### Features

* **merge:** an adopted merge keeps its place in the host lock's line with --arrived-at (T7748) ([37e852c](https://github.com/teamrig/teamrig/commit/37e852cd2f34e039eb79f0ebdf71e8096b227f49))
* **queue:** a dispatcher's claim on a parked step it took, stored apart from run records (T7748) ([c547b49](https://github.com/teamrig/teamrig/commit/c547b49d3ea94716f7111c6645a8a82132de08f9))
* **queue:** a newer dispatcher adopts an older one's waiting steps, and any dispatcher a dead one's untaken steps (T7748) ([3f207b0](https://github.com/teamrig/teamrig/commit/3f207b084f78272d82a197fbc7183a280acf7019))
* **queue:** a run whose step a newer dispatcher adopted lets its turn go and reports nothing (T7748) ([b134c4f](https://github.com/teamrig/teamrig/commit/b134c4fc6b4deb92bdf4d80168f5355a811197af))
* **queue:** claiming a parked step writes the claim before it removes the parked file (T7748) ([26b37bb](https://github.com/teamrig/teamrig/commit/26b37bbb5e4b08781e7be4626a8fc3dd3a733e19))

## [0.598.0](https://github.com/teamrig/teamrig/compare/teamrig-v0.597.1...teamrig-v0.598.0) (2026-12-23)


### Features

* **cli:** teamrig view reads a file in a guarded place, and guard refusals name it and the host's read tool (T7703) ([a1c04ba](https://github.com/teamrig/teamrig/commit/a1c04bac37de8a1edc169fabee14e28bb9562f36))
* **cli:** teamrig view refuses a secret file by its name or where its link leads (T7703) ([95eff60](https://github.com/teamrig/teamrig/commit/95eff60395685c79fe16cfd1a4f59b798ec43168))
* **cli:** the main entry asks the service first and loads the CLI only when it is not served (T7567) ([b031b32](https://github.com/teamrig/teamrig/commit/b031b324dd3322691d9d649cc3e975337bd8a74f))
* **guards:** the guard entry asks the service first and loads the CLI only when it is not served (T7567) ([784fade](https://github.com/teamrig/teamrig/commit/784fadeaca1e3b0de08026777719eab106188455))
* **hooks:** one wording of the read route a guard refusal names, per host (T7703) ([4e4e37e](https://github.com/teamrig/teamrig/commit/4e4e37e3944964e4ee98197daf94acccf1a98b64))
* **hooks:** tell a shell line that only runs teamrig view (T7703) ([810cf08](https://github.com/teamrig/teamrig/commit/810cf082862a626d6372ee9440fd185bd8a26731))
* **hosts:** each host's tool shape names its file read and search tools (T7703) ([690755c](https://github.com/teamrig/teamrig/commit/690755c11c94d5959e24a06603154cae00008ff0))
* **open:** refuse a start whose sandbox the host's own config would run as another, naming the setting (T7676) ([615b77a](https://github.com/teamrig/teamrig/commit/615b77ae43344245c7a483cfbae24b7578d439cf))
* **serve:** a hook client asks the running teamrig serve to run a hook, any failure a fallback (T7567) ([f88ab0c](https://github.com/teamrig/teamrig/commit/f88ab0c38ed55dca16f087ff48079a4a54c7e513))
* **serve:** a node hook client asks a running teamrig serve and says when none answers (T7567) ([15972ea](https://github.com/teamrig/teamrig/commit/15972ea67dd9cbeaf61151db171679d65da74759))


### Bug Fixes

* **cli:** the thin entries read the hook's own process under a name the caller-read check tells apart (T7567) ([0f21aa9](https://github.com/teamrig/teamrig/commit/0f21aa946ea45355866a16b9a2d745ebaabc7c83))
* **codex-cli:** on Windows, a workspace-write start needs a [windows] sandbox in config.toml (T7676) ([b1941da](https://github.com/teamrig/teamrig/commit/b1941da7e09f3a44a27b9a673c56e1e884a68d6e))
* **merge:** a files read gets a limit that grows with the files it reads (T7724) ([938b182](https://github.com/teamrig/teamrig/commit/938b18234e1e489bf3e1a0fa636bff1b133b5847))
* **permissions:** teamrig view stays off the read route until the security reviewer reads it as one (T7703) ([99f02d6](https://github.com/teamrig/teamrig/commit/99f02d6c3d106c375a8c8c2fbe1242b30906fe46))
* **queue:** the dispatcher folder goes only to a newer release, and an older idle dispatcher is stopped (T7740) ([ac4a7e5](https://github.com/teamrig/teamrig/commit/ac4a7e58f7efaae8f39572a1ae6d3a63e12a1eef))
* **serve:** the hook client sends only the variables the service's allowlist names (T7567) ([c4e91e5](https://github.com/teamrig/teamrig/commit/c4e91e56eaf73eb0b560e8e213614c2738059af5))
* **serve:** the hook route takes the shell guards' set line, sandbox-writer included (T7567) ([bfa29b0](https://github.com/teamrig/teamrig/commit/bfa29b0048bd2ebf649d6039e1ad16a56f4e7ffc))

## [0.597.1](https://github.com/teamrig/teamrig/compare/teamrig-v0.597.0...teamrig-v0.597.1) (2026-12-22)


### Bug Fixes

* **queue:** a waiter passes over another step being admitted once its wait was told, so the log no longer flaps every poll (T7666) ([fa5c80e](https://github.com/teamrig/teamrig/commit/fa5c80e59d7e4178504f1aa2ad46d599ce40a0be))

## [0.597.0](https://github.com/teamrig/teamrig/compare/teamrig-v0.596.0...teamrig-v0.597.0) (2026-12-22)


### Features

* **open:** a TerminalModes port resets the AI CLI's terminal modes on a TTY (T7708) ([d5389f0](https://github.com/teamrig/teamrig/commit/d5389f00e9759368968bdd43d0a528b092ba7903))


### Bug Fixes

* **open:** a tab's launcher turns the AI CLI's terminal modes off after it ends (T7708) ([55099a9](https://github.com/teamrig/teamrig/commit/55099a92e17c2ab9fc6b3b3ede78e9b55c54d0b1))
* **push-guard:** name missing working folder instead of git spawn error ([#3642](https://github.com/teamrig/teamrig/issues/3642)) ([b4b23b0](https://github.com/teamrig/teamrig/commit/b4b23b00d733d3b07d8d3fab3d76bcbbc9d39f3f))

## [0.596.0](https://github.com/teamrig/teamrig/compare/teamrig-v0.595.0...teamrig-v0.596.0) (2026-12-22)


### Features

* **budget:** the status line leads with a red teamrig hooks off mark, and reads the input's transcript path (T7631) ([4d03838](https://github.com/teamrig/teamrig/commit/4d038389953a6a64cb1fff83402d3a13218d27b0))
* **hosts:** a status input's transcript path, Claude Code's read and Antigravity's left to its hooks' entry (T7631) ([e51f16c](https://github.com/teamrig/teamrig/commit/e51f16c6765e9bd3db7163c03f3cfdce6480031e))
* **restore:** judge whether one session runs with its hooks off, from its restore entry and its last reply (T7631) ([fb7b827](https://github.com/teamrig/teamrig/commit/fb7b827145fa750120d99ae144b85fa531a0f094))
* **statusline:** a tab running with its hooks off says so on its own status line, full command and lean entry alike (T7631) ([69aac1e](https://github.com/teamrig/teamrig/commit/69aac1e81848be090ea3e9a23d13bf9118090da1))


### Bug Fixes

* **docs:** the hooks-off line names no AI CLI and quotes the mark as text, not a command (T7631) ([2a0cf5d](https://github.com/teamrig/teamrig/commit/2a0cf5d985c2b9791c18130a158c26435aceadf6))
* **hooks:** a prompt in a reopened tab whose start hook did not run gives the session its start (T7644) ([a3644ff](https://github.com/teamrig/teamrig/commit/a3644ff7359125882d9f938eda616898f161732b))

## [0.595.0](https://github.com/teamrig/teamrig/compare/teamrig-v0.594.0...teamrig-v0.595.0) (2026-12-22)


### Features

* **cases:** a handover's decisions and dead ends become draft case records at the fresh start ([#2931](https://github.com/teamrig/teamrig/issues/2931)) ([85f2b70](https://github.com/teamrig/teamrig/commit/85f2b70e57b354c6273b7c28d84bb9191119fed3))
* **cases:** the owning session turns a draft case record down with case drop, keeping its file ([#2931](https://github.com/teamrig/teamrig/issues/2931)) ([a7dc4f8](https://github.com/teamrig/teamrig/commit/a7dc4f806f8ac8fdf5948b7d78f5fd7e694c3004))
* **cases:** the parity page has a case-records row for each AI CLI ([#2931](https://github.com/teamrig/teamrig/issues/2931)) ([37c36c8](https://github.com/teamrig/teamrig/commit/37c36c866011c4f1aa05da5c3447704b72ea52ff))
* **check:** a warning an open task already covers names that task, not UNOWNED ([#814](https://github.com/teamrig/teamrig/issues/814)) ([4bb906a](https://github.com/teamrig/teamrig/commit/4bb906a7b1ac7d5dbf6c64cd857750a6c2bff70e))
* **cli:** issue transfer moves an issue to another of the team's repositories, its tasks' refs following it (T7571) ([e0432d1](https://github.com/teamrig/teamrig/commit/e0432d1e83071b689cb184020e54e8d9dde1c42c))
* **cli:** teamrig secrets file scans a whole file by the redactor's shapes (T7599) ([7f2fd6a](https://github.com/teamrig/teamrig/commit/7f2fd6ae95ca134dcda94a8cc831d5faebbbf156))
* **config:** add the owner-gated publicText key ([#3599](https://github.com/teamrig/teamrig/issues/3599)) ([7a5ecfc](https://github.com/teamrig/teamrig/commit/7a5ecfc18a6d1ae2510d074424f0d1e6e4400d92))
* **exec-guard:** warn when a raw gh write sends private words to a public repository ([#3599](https://github.com/teamrig/teamrig/issues/3599)) ([749001d](https://github.com/teamrig/teamrig/commit/749001d89b11c8ef195566c243a8983d504459c1))
* **github:** the GitHub connector moves an issue to another repository of its owner (T7571) ([675f91d](https://github.com/teamrig/teamrig/commit/675f91dd4c08e3ce086f738ef351be8cfaa4e39e))
* **hire:** under hiring.policy owner with an owner key enrolled, the owner's key signs a hire (T7420) ([102c9d2](https://github.com/teamrig/teamrig/commit/102c9d2815e67f60fba69a0194396796cf67f6d1))
* **hooks:** the exec guard names the command, program or client it refused (T7454) ([3f890e2](https://github.com/teamrig/teamrig/commit/3f890e23c179b2b971983389d675b9995dc93041))
* **hooks:** the gh write guard routes issue transfer to teamrig issue transfer (T7571) ([a695998](https://github.com/teamrig/teamrig/commit/a6959985d716ce99b9459f84f80e0edf54e14925))
* **hooks:** the path guards name the file or folder they refused (T7454) ([f763494](https://github.com/teamrig/teamrig/commit/f763494d5f3e482ee85db4415168067232de42a1))
* **hooks:** the push guard names the refspec, flag or folder it held back (T7454) ([f7c76d5](https://github.com/teamrig/teamrig/commit/f7c76d590ada6507e7fe500083543bba8fee2300))
* **hooks:** the secret guard names the file, variable or route it refused (T7454) ([25a0607](https://github.com/teamrig/teamrig/commit/25a0607918124b9e81a72ecde9397d7dcb4a6e01))
* **install:** a self-check step per AI CLI fails the install where teamrig is not set up (T7631) ([506419f](https://github.com/teamrig/teamrig/commit/506419f6476c7c0fb3b936f17f52d8297c286ac0))
* **issue:** refuse a post that holds one of the owner's publicText words ([#3599](https://github.com/teamrig/teamrig/issues/3599)) ([9582ca0](https://github.com/teamrig/teamrig/commit/9582ca085165128c89d17c5eb4bfef329e21f1d2))
* **issues:** a move says whether the tracker moved, answered or failed, and runs only on a fresh thread (T7571) ([411517c](https://github.com/teamrig/teamrig/commit/411517c9ce9798fca166d06989b711da2d653b00))
* **issues:** a tracker may move an issue to another repository, as an optional capability (T7571) ([c4dbe91](https://github.com/teamrig/teamrig/commit/c4dbe9150ee45f4a0443aee4255804cde1de8ed3))
* **permissions:** secrets file stays off the read route (T7599) ([16a356f](https://github.com/teamrig/teamrig/commit/16a356ffbab493ec79810fe92beb44c7926ff15c))
* **public-text:** add teamrig public-text check for a file or stdin ([#3599](https://github.com/teamrig/teamrig/issues/3599)) ([11788f5](https://github.com/teamrig/teamrig/commit/11788f5352df94b7caa431b87029ec0eb6a0a322))
* **public-text:** read the private text a raw gh write sends to a public repository ([#3599](https://github.com/teamrig/teamrig/issues/3599)) ([35cff8b](https://github.com/teamrig/teamrig/commit/35cff8bdee64aab36fdd60a037b6d452001391e6))
* **queue:** --after-run queues a detached step after another run of its session (T7656) ([3c7fb44](https://github.com/teamrig/teamrig/commit/3c7fb448f8071771033350b74ac3f90c92aceae4))
* **queue:** a detached run keeps its end record, and wakes no one when the step after it runs next (T7656) ([500e015](https://github.com/teamrig/teamrig/commit/500e015bc1d02a766fdc1db5a0a6ff4dc650f266))
* **queue:** a parked step can wait for a run's end record (T7656) ([a39092a](https://github.com/teamrig/teamrig/commit/a39092a4cf3307f853bf95e03cf056f24780ddf3))
* **queue:** the dispatcher holds a step until the run it follows ends (T7656) ([c6653d2](https://github.com/teamrig/teamrig/commit/c6653d244198ae11cac91ce3137ff3ee539af2ae))
* **secret-guard:** a text's secrets by the redactor's finders, each named by the line it starts on (T7599) ([c9b4d7e](https://github.com/teamrig/teamrig/commit/c9b4d7ed4fd7f4b7fcfc409cc022781009eef3b2))
* **serve:** a capped pool of hook threads runs hook calls in turn and replaces one past its time (T7567) ([e75b9ad](https://github.com/teamrig/teamrig/commit/e75b9ad573e9ac006ba6a9d3129ab893fc74f145))
* **serve:** a hook call carries only its host's and terminal's variables (T7567) ([415b9a5](https://github.com/teamrig/teamrig/commit/415b9a511d8b43331662276f0ff31c7ef51677a1))
* **serve:** a hook call whose run failed is answered 502, unsigned (T7567) ([054c295](https://github.com/teamrig/teamrig/commit/054c295000e8142d7ffb2e11286f8e0059d77904))
* **serve:** a hook route runs a signed hook call and signs its answer (T7567) ([5adeb92](https://github.com/teamrig/teamrig/commit/5adeb92b2ffa28778fffcff0cc056923b947e601))
* **serve:** a hook worker thread runs one hook call at a time with the caller's own variables (T7567) ([ad0ef29](https://github.com/teamrig/teamrig/commit/ad0ef29de68af607a54056d6047ef2d05a858a10))
* **serve:** a route reads its request's body once, capped and timed, never before the gate (T7567) ([60c4b68](https://github.com/teamrig/teamrig/commit/60c4b6889e488358b757e5a6b272887a89c641a1))
* **serve:** a start writes a hook key of its own, user-only and on the secret paths (T7567) ([5e1a2a7](https://github.com/teamrig/teamrig/commit/5e1a2a782fb443e881c99a27db2ea377609a9365))
* **serve:** sign a hook call and its answer with the hook route's own key (T7567) ([8ca9c57](https://github.com/teamrig/teamrig/commit/8ca9c57ad0434cd48e6631d45882cf78ffbeb7b3))
* **serve:** teamrig serve answers signed hook calls on its hook threads (T7567) ([a77a286](https://github.com/teamrig/teamrig/commit/a77a286e2edc92db4188bba551a1fa8adb98569d))
* **serve:** the gate lets a signed hook call through to the hook route alone (T7567) ([6d1f04e](https://github.com/teamrig/teamrig/commit/6d1f04e73fe82f30cc38f3a900800b9cd98f7658))


### Bug Fixes

* **cases:** a handover draft is its writer's to settle, and a line holding a secret is left out ([#2931](https://github.com/teamrig/teamrig/issues/2931)) ([ffe3af9](https://github.com/teamrig/teamrig/commit/ffe3af9e1f06eedf6172304bb98dd7d762ad93f5))
* **check:** a path covers only a one-file context warning; a total across files only by its config key ([#814](https://github.com/teamrig/teamrig/issues/814)) ([4ebc7b0](https://github.com/teamrig/teamrig/commit/4ebc7b05017cafd182bbbef9122e615ee6cedca0))
* **check:** a task naming a warned file as ~/... covers it too ([#814](https://github.com/teamrig/teamrig/issues/814)) ([1434c62](https://github.com/teamrig/teamrig/commit/1434c626c7a25eb6c75dc88d47011bf7655c6e5c))
* **codex:** a start that leaves the sandbox to the person's config adds no write root (T7648) ([ecef216](https://github.com/teamrig/teamrig/commit/ecef216cd4762520218ba96ff904f123020527c2))
* **config:** a bad budget or resource key no longer refuses every write (T7628) ([66f76ad](https://github.com/teamrig/teamrig/commit/66f76ad81846d4ece3a5564e1bd1b81476e791f1)), closes [#3768](https://github.com/teamrig/teamrig/issues/3768)
* **config:** open.headroom.closeIdleMinutes takes 1 minute and up (T7628) ([fd146af](https://github.com/teamrig/teamrig/commit/fd146afab1c5c14b0b1d8d823ca243afa413330d)), closes [#3768](https://github.com/teamrig/teamrig/issues/3768)
* **core:** bound the email and host shapes, so a long run reads in linear time ([#3599](https://github.com/teamrig/teamrig/issues/3599)) ([7a165ff](https://github.com/teamrig/teamrig/commit/7a165ffa2155b9c425e0f64387d53a7651040cd3))
* **install:** a failed step stops the install and its verdict is the last line (T7631) ([8d2a77a](https://github.com/teamrig/teamrig/commit/8d2a77a7cc108029feda6c080d8dcdea2f466126))
* **public-text:** find the --fill command past -R and its new alias ([#3599](https://github.com/teamrig/teamrig/issues/3599)) ([53d91ef](https://github.com/teamrig/teamrig/commit/53d91ef4d932bfec36d9b328b4f24b26471f6de4))
* **public-text:** name a warned call by its command words only ([#3599](https://github.com/teamrig/teamrig/issues/3599)) ([e4c179d](https://github.com/teamrig/teamrig/commit/e4c179dc364086b1f668146cbc55d0e148f41123))
* **public-text:** name text gh builds when it runs as unreadable ([#3599](https://github.com/teamrig/teamrig/issues/3599)) ([a5ddeb0](https://github.com/teamrig/teamrig/commit/a5ddeb0cc1c49d4c95c0200cfcf2c95792528935))
* **public-text:** place every hit in one pass and list the first ten ([#3599](https://github.com/teamrig/teamrig/issues/3599)) ([46ffd8c](https://github.com/teamrig/teamrig/commit/46ffd8c400b094fd57ab3d586c1aa51bbdb1e22f))
* **public-text:** read a file a gh write names only up to a cap ([#3599](https://github.com/teamrig/teamrig/issues/3599)) ([1a10e31](https://github.com/teamrig/teamrig/commit/1a10e31dd1fc5c03a048a80c7274d6cfb290647d))
* **public-text:** read the text first and bound a line's lookups together ([#3599](https://github.com/teamrig/teamrig/issues/3599)) ([cf511bc](https://github.com/teamrig/teamrig/commit/cf511bcbdc967bdc04dddbb086b02db7fe1e4066))
* **serve:** a hook thread's load outlives a call's cap, so a slow host still gets a loaded thread (T7567) ([b4ee092](https://github.com/teamrig/teamrig/commit/b4ee09253a558b226a4d70e8363e73ecfa6a6b3a))
* **ship:** put a merge group back in the queue when no runner took a leg (T6946) ([8111485](https://github.com/teamrig/teamrig/commit/81114850c38cbe62345ddd95b5c62fa1ca90e101))
* **wake:** the idle pass's quiet line is spent once its tab runs a turn after it (T7657) ([8ba28f6](https://github.com/teamrig/teamrig/commit/8ba28f6dd7fe09e8bd4a50d95005dbb3e2985f56))

## [0.594.0](https://github.com/teamrig/teamrig/compare/teamrig-v0.593.0...teamrig-v0.594.0) (2026-12-21)


### Features

* **open:** a quiet session closes after 15 min by default, the owner's pick (T7632) ([4a482af](https://github.com/teamrig/teamrig/commit/4a482af63ca631536c57588f7155e616504e6b0b))


### Bug Fixes

* **open:** a new tab's memory floor scales with the host's RAM, and the refusal says how to lower it (T7632) ([efd4a9e](https://github.com/teamrig/teamrig/commit/efd4a9ec4f92b4a38e88fa6333f0d081a5b3a43b))
* **refresh:** a wake sent through a pending restart keeps it armed for that prompt alone ([#2996](https://github.com/teamrig/teamrig/issues/2996)) ([36e10a4](https://github.com/teamrig/teamrig/commit/36e10a432a18fb668c8339ed89334d76d0b20303))
* **refresh:** hold a pending refresh's compaction to 80% of a large window reported ([#3757](https://github.com/teamrig/teamrig/issues/3757)) ([0eb1094](https://github.com/teamrig/teamrig/commit/0eb1094b1ca47d0b2a8d9963522345de41fd7b7f))
* **register:** a security card parked on the leader's wait keeps its owner parts ([#2197](https://github.com/teamrig/teamrig/issues/2197)) ([f4cfac8](https://github.com/teamrig/teamrig/commit/f4cfac89327cf71b4bcf78b1f9adefe6564bdcb2))
* **restore:** a slow environment broadcast no longer fails the Windows PATH write ([70bf035](https://github.com/teamrig/teamrig/commit/70bf035a26118aeefa5c67340754e9bef8745617))
* **wake:** wake through a restart the tab still holds past a short grace ([#2996](https://github.com/teamrig/teamrig/issues/2996)) ([ff34cb1](https://github.com/teamrig/teamrig/commit/ff34cb1ff2efe419c1b51770a0cd9b546b81379e))

## [0.593.0](https://github.com/teamrig/teamrig/compare/teamrig-v0.592.0...teamrig-v0.593.0) (2026-12-21)


### Features

* **antigravity-cli:** the launcher ranks agy's modes plan, accept-edits, auto for the sandbox writer (T7544) ([c2d2a0b](https://github.com/teamrig/teamrig/commit/c2d2a0bb57c59ef388cace46be18f83243b84373))


### Bug Fixes

* **delivery:** a fresh line shell's start is bounded apart from its first script (T5667) ([18c34eb](https://github.com/teamrig/teamrig/commit/18c34eb99966fb46c1ac6e5d20a5dae584b20856))
* **meetings:** a started meeting lists when it was held, its booked slot after (T7554) ([e3f86af](https://github.com/teamrig/teamrig/commit/e3f86af4328ef460101f4e61da6effead23a798f))

## [0.592.0](https://github.com/teamrig/teamrig/compare/teamrig-v0.591.0...teamrig-v0.592.0) (2026-12-21)


### Features

* **opencode:** launch OpenCode sessions, resume them and read their identity ([1dedbbe](https://github.com/teamrig/teamrig/commit/1dedbbe3084d8bfc0dd962fbe4656ef8c600f4e0))
* **opencode:** read OpenCode session transcripts from session export ([f018f02](https://github.com/teamrig/teamrig/commit/f018f0299ceb8aa1a91ba3f1135463ccf633c493))
* **register:** check flags WAIT-CYCLE for a handed-back review deadlock and READY-LATE for work ready over an hour ([#2995](https://github.com/teamrig/teamrig/issues/2995)) ([c117073](https://github.com/teamrig/teamrig/commit/c117073e3514a27d32c16482f91fc6ace9b0ab3e))

## [0.591.0](https://github.com/teamrig/teamrig/compare/teamrig-v0.590.0...teamrig-v0.591.0) (2026-12-21)


### Features

* **idle:** the idle pass closes a quiet session after 30 min by default, not 60 ([#1944](https://github.com/teamrig/teamrig/issues/1944)) ([c562c03](https://github.com/teamrig/teamrig/commit/c562c038378087f6c62bfa730c91ec7dccea388d))

## [0.590.0](https://github.com/teamrig/teamrig/compare/teamrig-v0.589.0...teamrig-v0.590.0) (2026-12-21)


### Features

* **budget:** the root asks one week trim card for its tree, and each sub-team's day start moves its own part once (T7480) ([2b256ff](https://github.com/teamrig/teamrig/commit/2b256ffea8cb79f02bada5ce51ee0a249bb0127c))
* **cli:** a command may be three words (T7373) ([5b133a6](https://github.com/teamrig/teamrig/commit/5b133a65ea6d91e49f7e01926bf00e9e482c4817))
* **cli:** a team in a shared tree trims only its part of the tree's need, and the dry run prints the split (T7480) ([e84fce4](https://github.com/teamrig/teamrig/commit/e84fce4bac059361477c02402b9014acf505a515))
* **cli:** advisory collaborators moves under the github group (T7373) ([8310ca1](https://github.com/teamrig/teamrig/commit/8310ca12179cb14dc7116a6e91c0c1307ec980e3))
* **cli:** pick each sub-team's part of the tree's trim in its own register, the owner's keeps held (T7480) ([4447cd0](https://github.com/teamrig/teamrig/commit/4447cd05917e3cb0964808ec27e471bd566a8440))
* **cli:** read the week trim of the whole team tree, each team's forecast against its share, split by overrun (T7480) ([08b6811](https://github.com/teamrig/teamrig/commit/08b681141d4e3c1ed880d4b279009f8522900389))
* **cli:** register advisory collaborators as a write command with its usage lines (T7373) ([54a095b](https://github.com/teamrig/teamrig/commit/54a095b79777ebcb123dc9180b387699acc1467b))
* **cli:** the advisory collaborators handler: preview, approved add, removal, each other seat kept (T7373) ([2e558e8](https://github.com/teamrig/teamrig/commit/2e558e8ff912c3f284c812c9c0b2e87f8e22c5bc))
* **cli:** update takes the card flags and tells the task's owner who edited the card ([#3699](https://github.com/teamrig/teamrig/issues/3699)) ([5ddb6d8](https://github.com/teamrig/teamrig/commit/5ddb6d814d040f0cc025b7b09450fdca69fcc0f9))
* **github:** gh runner takes the open advisories' read and one advisory's collaborator lists (T7373) ([b36d3b3](https://github.com/teamrig/teamrig/commit/b36d3b3b1a9493e8439207bc0ed08f1afd3ccf93))
* **github:** the tracker port reads open security advisories and sets who collaborates on one (T7373) ([6ff3d3e](https://github.com/teamrig/teamrig/commit/6ff3d3e82d7497314ed8321a26a1b3d55154b5e0))
* **hooks:** the handover guard lets a session write only its own &lt;id&gt;/&lt;id&gt;.md (T6412) ([15fd796](https://github.com/teamrig/teamrig/commit/15fd796960c6b76f0463390bad4fc253740fea4c))
* **issues:** plan an advisory collaborator change as whole lists, each other user and team kept (T7373) ([d1fd1d2](https://github.com/teamrig/teamrig/commit/d1fd1d211ea16f5ae8cc6dfb6adbf39c6ed7e9d2))
* **open:** a session's running tabs read from its launchers, not its record (T7569) ([96c8b53](https://github.com/teamrig/teamrig/commit/96c8b531a3bb0333baf49c7a3ee87710288a712e))
* **open:** grant a write-limited start its own handover folder as a write root (T6412) ([fb242d9](https://github.com/teamrig/teamrig/commit/fb242d9343ffa7fe162cf40d5059c92e71fad17a))
* **refresh:** keep each session's handover in a folder of its own (T6412) ([0280e75](https://github.com/teamrig/teamrig/commit/0280e753f43f42e34c24bd92c5822166047f39cf))
* **register:** a leader edits the card of a task waiting on the owner ([#3699](https://github.com/teamrig/teamrig/issues/3699)) ([e85e658](https://github.com/teamrig/teamrig/commit/e85e6587a8458cd77440d3bdb7a6074412cc0482))
* **register:** an approval's note names a login only as a whole word, case aside (T7373) ([ea7746b](https://github.com/teamrig/teamrig/commit/ea7746b63190f812a98669c92850fe30902222b0))
* **register:** split the week trim's need over a team tree, over-share teams first, off teams kept out (T7480) ([7a45b5a](https://github.com/teamrig/teamrig/commit/7a45b5a7a31aa4edd14777f3bf638cc5b65eb9fe))
* **register:** the week trim card of a team tree asks every team's moves on one card, grouped by team (T7480) ([a1869f6](https://github.com/teamrig/teamrig/commit/a1869f61ddf4ba1c0b546edd99a1c6026936a17c))
* **register:** the week trim record holds each sub-team's part, and a sub-team plans its part's moves once (T7480) ([2e20f17](https://github.com/teamrig/teamrig/commit/2e20f176cbdb7299c497b2573c46b5415522f0e5))
* **rules:** rule 4 has a found defect, and each real risk, added as a task with its issue that turn (T7073) ([63c5072](https://github.com/teamrig/teamrig/commit/63c50724bac744b3d2736c2537f5db22b46edbbc))


### Bug Fixes

* **antigravity-cli:** run hook lines through the kit launcher ([#2936](https://github.com/teamrig/teamrig/issues/2936)) ([f2768c6](https://github.com/teamrig/teamrig/commit/f2768c68847655136edee8689b6a62fe90114694))
* **budget:** the day start trims nothing for a team with no week plan in force, never refuses (T7480) ([ddfcaaa](https://github.com/teamrig/teamrig/commit/ddfcaaa6a49d46ce0be3946f199a0ba47f4c249e))
* **chat:** redaction removes format characters first, and cuts shortened private IPv6 addresses and home folders with a space in their name ([#3613](https://github.com/teamrig/teamrig/issues/3613)) ([f2cbd78](https://github.com/teamrig/teamrig/commit/f2cbd78fd3f07a45285a3cb4636f0191358e652c))
* **close:** close ends a session's second tab, found by its launcher, and keeps its own (T7569) ([6f0b99b](https://github.com/teamrig/teamrig/commit/6f0b99b1a1aaf8daf84b895eb55a5df8ed95b455))
* **docs:** the command-line check reads a three-word command, as the CLI does (T7373) ([0e0e78b](https://github.com/teamrig/teamrig/commit/0e0e78ba272eed1a3abef79d23582afcae2490f6))
* **doctor:** read a deny-rules file once whatever its spelling on the OS (T6460) ([16fb004](https://github.com/teamrig/teamrig/commit/16fb004346a7a00883d21dbc19d98c0e79d9a572))
* **hooks:** a hook refusal's triage line names the first 3 tasks in progress, then how many more ([bc1d0d8](https://github.com/teamrig/teamrig/commit/bc1d0d873876ead524751aaad4f499abbf45991e))
* **hooks:** the approval rank comes from each host's declared order, not a fixed list (T7504) ([4681ad3](https://github.com/teamrig/teamrig/commit/4681ad3f60ed33808ac871ee5eb9700cd6103ae0))
* **idle:** the idle pass judges at most 8 sessions at once and takes no second look past the wake check's deadline ([#2901](https://github.com/teamrig/teamrig/issues/2901)) ([a258838](https://github.com/teamrig/teamrig/commit/a258838a155e26eefbfe26f9dcf1bd99b91086b5))
* **install:** the task UI's marketplace is added from teamrig/ui, its new repository name (T6212) ([e7345fa](https://github.com/teamrig/teamrig/commit/e7345fa8ceffdf50b57790344a00a57af20554a7))
* **kit:** a Windows install mark run stopped at its time limit says it timed out, not no output (T7340) ([aef0b12](https://github.com/teamrig/teamrig/commit/aef0b12923344b1c789fd809013952ab1ca69ed4))
* **meetings:** a booked meeting started from outside the met session's own agent wakes its tab (T7553) ([abfc6e3](https://github.com/teamrig/teamrig/commit/abfc6e363a6127c014ff4a3c3df108103145b073))
* **open:** a tab its launcher runs counts as the session's live run when its record names an ended process (T7569) ([608239b](https://github.com/teamrig/teamrig/commit/608239b9bf0f8f20a0475ad58fda5edc9530815b))
* **push-guard:** read make's shortest --file prefixes, and podman's --remote as a flag ([b84663a](https://github.com/teamrig/teamrig/commit/b84663af2476ca8a7bb766cbc2987b2868e0f604))
* **register:** a sub-team applying its part of the week trim re-runs the keep rules in its own register (T7480) ([f38418f](https://github.com/teamrig/teamrig/commit/f38418f3f8daab55104c664c7f4df606ebb3b7d4))
* **secret-guard:** a camelCase password field name marks its value ([cdd8fed](https://github.com/teamrig/teamrig/commit/cdd8fed5bce97fe1cf5e3282811ec4c333c0236d))
* **secret-guard:** a YAML line inside a code string ends its value where the string closes (T7412) ([a6d3e9e](https://github.com/teamrig/teamrig/commit/a6d3e9e0bac15287ab3d22bb8916c8a53d5b3032)), closes [#3641](https://github.com/teamrig/teamrig/issues/3641)
* **secret-guard:** redactor treats password-field values in form dumps as secret-like ([02e524d](https://github.com/teamrig/teamrig/commit/02e524d94388692b844175f5b6886bd2375610da))
* **secret-guard:** the brace scan looks inside a span that does not parse ([86468fe](https://github.com/teamrig/teamrig/commit/86468feb8cbb53447acd3077a082684fb93ca162))
* **secret-guard:** the brace scan walks objects after up to 32 stray braces ([c167c86](https://github.com/teamrig/teamrig/commit/c167c86c7547157d86807acfcb4a8f22c32f2565))
* **secret-guard:** the form-field finder names each value as the result shows it ([fb83305](https://github.com/teamrig/teamrig/commit/fb833057de1abbebddf3b9955afee15160e0922d))
* **secret-guard:** the form-field finder takes whole values and named attributes only ([9f9de33](https://github.com/teamrig/teamrig/commit/9f9de3395af66ce04e25fe645f9c240e2be99c8b))
* **secret-guard:** the form-field finder walks JSON past a brace that never closes ([500e30e](https://github.com/teamrig/teamrig/commit/500e30e7b8b7b580140759bb9fbf0a6e365e85e1))
* **secret-guard:** the form-field walk reads a parsed dump at any depth, with a stack of its own ([a6ac267](https://github.com/teamrig/teamrig/commit/a6ac267fbdeca8a51bd4511cb2a9f1af58b0c3e3))
* **ship:** the pane's ship profile is keyed teamrig/ui, its old names kept as aliases (T6212) ([0b8fd41](https://github.com/teamrig/teamrig/commit/0b8fd41ef9690f0e03279320ecc7318dfcef95b1))
* **ui:** the pinned UI release is fetched from teamrig/ui, its repository's new name (T6212) ([a844ab6](https://github.com/teamrig/teamrig/commit/a844ab60fc879e96229f4259ffb094e6f2794205))


### Performance Improvements

* **statusline:** the status line launcher runs the lean entry in its own process (T7567) ([b0d2385](https://github.com/teamrig/teamrig/commit/b0d2385d278a87387cdab0ee466cca0ed2a50760))

## [0.589.0](https://github.com/teamrig/teamrig/compare/teamrig-v0.588.0...teamrig-v0.589.0) (2026-12-20)


### Features

* **roles:** roles grant and revoke take the owner's key proof once one is enrolled (T7418) ([b23a4b4](https://github.com/teamrig/teamrig/commit/b23a4b4782f96c9fed46a701fa8fd94347ab9372))


### Bug Fixes

* **open:** a tab a host's tool opens starts its AI CLI in color (T7479) ([466e9b3](https://github.com/teamrig/teamrig/commit/466e9b32a0e6098e1fe002c9b8fdfb5893c2060c))
* **register:** a card handing only its run step prints it as the run step, never a decision (T7376) ([d5fb4d0](https://github.com/teamrig/teamrig/commit/d5fb4d0036be38db277d4ef5d8b87854ed1f97b3))
* **register:** a new owner ask never builds on a card the owner already decided (T7376) ([63153dc](https://github.com/teamrig/teamrig/commit/63153dc6801335e69716bc49adeade372b456325))

## [0.588.0](https://github.com/teamrig/teamrig/compare/teamrig-v0.587.0...teamrig-v0.588.0) (2026-12-20)


### Features

* **burst:** under burst.policy owner, an enrolled owner key signs burst start (T7419) ([12821f2](https://github.com/teamrig/teamrig/commit/12821f2dc350f62256b16f8b38436618435e4207))
* **cli:** start the week trim's day run hidden once per team day and stage (T7480) ([0fda8bf](https://github.com/teamrig/teamrig/commit/0fda8bf9d97c4167df37facc7677b69428a2545b))
* **cli:** trim day asks or applies the week trim at the day start, and trim apply --card answers its card (T7480) ([65ed658](https://github.com/teamrig/teamrig/commit/65ed6584802feefd58da1670eec0c7d6abc93193))
* **host:** let a permissions writer name the allow rules it leaves out ([c3a26df](https://github.com/teamrig/teamrig/commit/c3a26dfd63ff27da6f6b799279bfa615705f69a5))
* **host:** let deny rules report the lines that still hold ([de7b985](https://github.com/teamrig/teamrig/commit/de7b985c0010d25746b966a59c57322ebd2c8ab1))
* **install:** name the allow rules the auto mode step leaves out ([b0f1ffc](https://github.com/teamrig/teamrig/commit/b0f1ffc5d502e30e3f2d22a04ef1fe39a0332cd7))
* **opencode:** bridge permission.evaluate and route MCP tools ([53f2fbd](https://github.com/teamrig/teamrig/commit/53f2fbdeb07bd0109673026f45b3c0d19b5fa929))
* **opencode:** judge a tool call again at permission.evaluate when its input changed ([b512432](https://github.com/teamrig/teamrig/commit/b5124323c068ba3f0528b603bddd304cb3a8276a))
* **opencode:** write allow rules in the legacy permission object ([0113595](https://github.com/teamrig/teamrig/commit/0113595a9953ac22d50924fe663c59fb7544d150))
* **register:** the week trim card's words, its day and the owner gate it names (T7480) ([63dfd9f](https://github.com/teamrig/teamrig/commit/63dfd9fe6cb59722564c8a0ef5afef8ad920c7d9))


### Bug Fixes

* **budget:** the day trim leaves a card the owner answered to the lead, and Keep all gets its --keep-all route (T7480) ([d73dc01](https://github.com/teamrig/teamrig/commit/d73dc016d6319d57e253f707591b453693f6ce37))
* **opencode:** read patchText and v2 tool fields for guards ([cba2609](https://github.com/teamrig/teamrig/commit/cba2609ce27e5ff9654932e3097a27f06f766c38))

## [0.587.0](https://github.com/teamrig/teamrig/compare/teamrig-v0.586.0...teamrig-v0.587.0) (2026-12-20)


### Features

* **connectors:** a codehost.private-report-fix step says how a reporter's fix lands (T7453) ([a690560](https://github.com/teamrig/teamrig/commit/a690560d8da722213e1395e208eab33b3c1f9703))
* **connectors:** a private report's fix takes its route by severity (T7453) ([7e94baa](https://github.com/teamrig/teamrig/commit/7e94baaa193a8d8fc903069fb9816e3e916096f8))

## [0.586.0](https://github.com/teamrig/teamrig/compare/teamrig-v0.585.0...teamrig-v0.586.0) (2026-12-20)


### Features

* **antigravity-cli:** read block rules from CLI settings and shared config.json ([6d005dd](https://github.com/teamrig/teamrig/commit/6d005dd978674b44a2c19476aa2988112aaa7dcc))
* **antigravity:** map approval modes to agy --mode in launcher restrictions ([f2f5049](https://github.com/teamrig/teamrig/commit/f2f50494a107c8139e8c5f348f1fa545bdccf010))
* **claude-code:** read block rules from project, local and managed settings layers ([9115b44](https://github.com/teamrig/teamrig/commit/9115b44e0824b19cbcda81cb58514801f382c683))
* **hooks:** carry reached paths or words in refusal verdicts and triage lines ([b2250d5](https://github.com/teamrig/teamrig/commit/b2250d523e54afa83b4ce0783218a0ef3fd5dd88))
* **host:** the steps port names what a person does by hand after a plugin install, per AI CLI (T7022) ([a53f308](https://github.com/teamrig/teamrig/commit/a53f308e07d906f747d90275a0bc09cd041a2496))
* **install-guard:** report the path or word reached in refusals ([ca9efc6](https://github.com/teamrig/teamrig/commit/ca9efc6963e1eec86a863f2a9e0ab5930be3b3c1))
* **install:** a last hand-off step names each install problem with its fix and the steps left by hand, in order (T7022) ([df84258](https://github.com/teamrig/teamrig/commit/df84258c4487a3d2d027dd72a594e8c60535dd22))
* **picker-guard:** report the refused cd in cd-compound refusals ([57824c5](https://github.com/teamrig/teamrig/commit/57824c502c31f3afb09c2f055bd7befb71d53082))
* **ports:** read block rules and extra settings places in jsonSettingsDenyRules ([837573b](https://github.com/teamrig/teamrig/commit/837573b7efacff4d29919a2ed85a50b2f1bf7150))


### Bug Fixes

* **events:** reload scope when settings move while publishing ([#3647](https://github.com/teamrig/teamrig/issues/3647)) ([56448af](https://github.com/teamrig/teamrig/commit/56448af656fcd1d5c15e46757b3a3692d40a4678))
* **install:** the trust step names the team's own project folders, not any folder (T7022) ([4289709](https://github.com/teamrig/teamrig/commit/42897093d12b7bbe4001b4c8830a1f3687b2890e))
* **register:** a new wait on another session's task tells and wakes its owner ([#2994](https://github.com/teamrig/teamrig/issues/2994)) ([a371a3a](https://github.com/teamrig/teamrig/commit/a371a3ada6a019b10b3893f258cdaed8bf36f5b9))
* **register:** a waited-on owner is told and woken when the note spans lines ([#2994](https://github.com/teamrig/teamrig/issues/2994)) ([1f5c3c6](https://github.com/teamrig/teamrig/commit/1f5c3c69cf391235e2e56449e34368619f3ae3d2))
* **wake:** a wait that clears wakes its owner past wake.priority, once ([#2993](https://github.com/teamrig/teamrig/issues/2993)) ([4b753a3](https://github.com/teamrig/teamrig/commit/4b753a346cbb1761b64ca6ce5e0f478f502e6a3d))

## [0.585.0](https://github.com/teamrig/teamrig/compare/teamrig-v0.584.0...teamrig-v0.585.0) (2026-12-20)


### Features

* **budget:** budget setup takes the owner's key proof once one is enrolled (T7422) ([9db2a53](https://github.com/teamrig/teamrig/commit/9db2a5388f73c90a56854d9e526bf52e9b5c73d1))
* **check:** HOST-CHANGED names the owner's command that pins the host again ([#2282](https://github.com/teamrig/teamrig/issues/2282)) ([bffeccb](https://github.com/teamrig/teamrig/commit/bffeccb90cda6e96cfaa5b086951cd943d706158))
* **check:** SECRET-HOOK and STAMP-HOOK name teamrig install as the fix where the scripts sit in the git folder (T7021) ([963a75e](https://github.com/teamrig/teamrig/commit/963a75eb1100e1f9c63a742e262c6202ead444f6))
* **cli:** owner pin pins a terminal host's files as they are now, or goes back ([#2282](https://github.com/teamrig/teamrig/issues/2282)) ([e9114e8](https://github.com/teamrig/teamrig/commit/e9114e81c7d09deacce4b880b42b4eb0c4e5d341))
* **cli:** trim apply and trim undo retag the week trim's moves and put them back (T7480) ([61f2fb1](https://github.com/teamrig/teamrig/commit/61f2fb1402f3039c36a3675d518a418029fe7826))
* **codex-cli:** the config pins port writes a workspace-write start's pins into Codex's own config and puts them back (T7021) ([eb75a6b](https://github.com/teamrig/teamrig/commit/eb75a6b52e0e7002567a6464e36f8fa52e389728))
* **codex-cli:** the config.toml line editor sets a key to any value and takes one out (T7021) ([80b69e4](https://github.com/teamrig/teamrig/commit/80b69e44acc73a904691cb18f59f498e10c3af43))
* **config:** a terminal host pin keeps the pin before it and whether the team's copy runs ([#2282](https://github.com/teamrig/teamrig/issues/2282)) ([461e064](https://github.com/teamrig/teamrig/commit/461e064d1d7173f4fe08251cb5687351debd4ee3))
* **git-hooks:** a marked block of hook lines a sh hook script takes before its first exit, and takes out as it was (T7021) ([9802490](https://github.com/teamrig/teamrig/commit/98024907a0f089b7cf976d26ca7847cd467d708b))
* **git-hooks:** a port that tells where a repository's hook scripts live and keeps their modes (T7021) ([7b8210f](https://github.com/teamrig/teamrig/commit/7b8210fd7ec30ed2cc498ea1b362adb2c0a57672))
* **hosts:** a deny edit port adds and takes out the secret deny lines in the person's own file (T7021) ([104cdff](https://github.com/teamrig/teamrig/commit/104cdff0381c9c3df38a5cf9cb22da3824973ff9))
* **install:** a deny lines step adds the secret deny lines each AI CLI lacks to the person's own file, recorded first (T7021) ([1ee04a5](https://github.com/teamrig/teamrig/commit/1ee04a50a6bd57b3618577eb2b30d74fa4d6f5de))
* **install:** a team under a workspace-write sandbox gets its pins in each AI CLI's own config where passing them costs the session a feature (T7021) ([fc525f9](https://github.com/teamrig/teamrig/commit/fc525f93fdeb81b9c1d49d47f29f79e06e7a6355))
* **install:** an install record in the kit home names the deny lines install added to each file (T7021) ([9be0018](https://github.com/teamrig/teamrig/commit/9be00184bb1a8375ed9b9e7873834daf1909dd9e))
* **install:** install adds the secret scan and stamp lines to each team repository's hook scripts as a marked block (T7021) ([ed1aa24](https://github.com/teamrig/teamrig/commit/ed1aa24526f8d47e4ad8471f6515a5427aca30ad))
* **install:** kit uninstall puts back the sandbox settings install changed in a host's config (T7021) ([69c32dc](https://github.com/teamrig/teamrig/commit/69c32dc3e9aeaf24e3346f3b1ca2df529d09da82))
* **install:** the install record names each sandbox setting install changes, with the value it had (T7021) ([4c2d840](https://github.com/teamrig/teamrig/commit/4c2d840994c617192de5845b9d3e5e0343d94890))
* **install:** the install record names the block install put into each git hook script (T7021) ([9b91a83](https://github.com/teamrig/teamrig/commit/9b91a833b7d42bee41eb184f6ed3dfe4e1601801))
* **kit:** kit uninstall takes out each git hook block install recorded, and nothing else (T7021) ([95b2196](https://github.com/teamrig/teamrig/commit/95b2196083aa3ece558ae506543d120ffd1b937f))
* **kit:** kit uninstall takes out only the deny lines the install record says install added (T7021) ([1313c91](https://github.com/teamrig/teamrig/commit/1313c91401483dfaff66822eecb5cda4639383af))
* **pr:** pr approve and pr merge check the owner's recorded approval (T7421) ([1e09546](https://github.com/teamrig/teamrig/commit/1e0954611311f061cd449b978ccfa9a424365012))
* **register:** a description shape of plain sections, What, Why, Done when and Details (T7379) ([06700c6](https://github.com/teamrig/teamrig/commit/06700c6bee2ca596fd051ee47b983eea131ce326))
* **register:** add and update name the sections a description lacks, never refusing it (T7379) ([48d521c](https://github.com/teamrig/teamrig/commit/48d521ca88a6f5c27a3e180228c70dd66a475de9))
* **register:** show prints a description's sections as readable blocks, the machine fields after (T7379) ([efbeff2](https://github.com/teamrig/teamrig/commit/efbeff2903f4f2131df17601ccbbd82ed7c901d7))
* **register:** the week trim's record and undo plan, and a named task kept (T7480) ([0c12231](https://github.com/teamrig/teamrig/commit/0c122315813146a857f57812bfe9ca8dd0300c19))
* **terminals:** a host's files found, run from its copy and pruned for a new pin ([#2282](https://github.com/teamrig/teamrig/issues/2282)) ([033aad0](https://github.com/teamrig/teamrig/commit/033aad0f98b8dba1fe7a4bd687d32d4d1267b22f))
* **terminals:** a program's capabilities asked once, whatever majors it lists ([#2282](https://github.com/teamrig/teamrig/issues/2282)) ([34fa16e](https://github.com/teamrig/teamrig/commit/34fa16ea033e470bcf40b3bb90c6ee943d6c5d27))
* **uninstall:** kit uninstall names each sandbox setting it puts back, from and to (T7021) ([0944f36](https://github.com/teamrig/teamrig/commit/0944f36a696506dae4daada0909310bda12272be))
* **worktree:** read every local value of the config keys a pattern matches (T5398) ([6c29d5e](https://github.com/teamrig/teamrig/commit/6c29d5e6fd5bbc35d1a4e29aa029e0b09db4ef8b))


### Bug Fixes

* **audit:** a hand step's git call that blanks every credential helper and ssh is pinned, not refused (T7375) ([5a03eb8](https://github.com/teamrig/teamrig/commit/5a03eb8aa1c549cd72407479d44e9fd7f908bd69))
* **changes:** read a release tag of any length without overflowing the stack (T7195) ([5b0cb85](https://github.com/teamrig/teamrig/commit/5b0cb854d099848f794b8c0fa12788a868673219))
* **cli:** owner pin reads the config against the user home, and its refusal names an agent, as main's owner commands now do ([#2282](https://github.com/teamrig/teamrig/issues/2282)) ([29abf98](https://github.com/teamrig/teamrig/commit/29abf987f66fb8d0f4420262d196e29b33ef9273))
* **cli:** the terminal host pins load through the deferred ports at their first use, so a guard thread's start stays under its file ceiling ([#2282](https://github.com/teamrig/teamrig/issues/2282)) ([adf47f1](https://github.com/teamrig/teamrig/commit/adf47f1dc3fae0f84e6c0043c0c5a89e164e28c7))
* **cli:** worktree add wires the kit launcher and start re-wires an old helper line (T5398) ([e992046](https://github.com/teamrig/teamrig/commit/e9920463326b91e009c2ab66f4e4737bbb790f76)), closes [#3693](https://github.com/teamrig/teamrig/issues/3693)
* **codex-cli:** a restore skips a key already back at its old value instead of naming it kept (T7021) ([50d0944](https://github.com/teamrig/teamrig/commit/50d09449b9918c5079fc11b1fef6c1348799957a))
* **codex:** putting back the sandbox pins refuses a key or value install could not have written, and names each one it puts back (T7021) ([c29cc93](https://github.com/teamrig/teamrig/commit/c29cc93427dcdaa8eccfca32b16362ff79cb749a))
* **doctor:** the deny-missing finding names teamrig install as its fix where the AI CLI's deny lines can be edited (T7021) ([2e72850](https://github.com/teamrig/teamrig/commit/2e728507f1a0ba1d6d66eeef9ff386ec15ddf9ab))
* **hooks:** a session's write in a team's folder of terminal host copies is refused, by a file tool or a shell line ([#2282](https://github.com/teamrig/teamrig/issues/2282)) ([795cd04](https://github.com/teamrig/teamrig/commit/795cd047628fca2bb4f147bedbc052216304e63b))
* **install:** a PENDING pre-push line prints the block's own lines to paste, which hand git's ref lines back (T7021) ([b26cba6](https://github.com/teamrig/teamrig/commit/b26cba616402e7f023e6b26404b86961e9fb1241))
* **install:** a PENDING pre-push line says to put it before any line that reads stdin (T7021) ([373044f](https://github.com/teamrig/teamrig/commit/373044f8a29141e3341093065884a96f3ff96404))
* **install:** the hook block goes right after the #! line, pre-push's gives git's stdin back, and a linked hook script is left alone (T7021) ([1e7dec9](https://github.com/teamrig/teamrig/commit/1e7dec99ae1050d1d2a30261f4012f5d3617b8e2))
* **install:** the install record is one of the kit entries the install guard keeps from sessions (T7021) ([c465600](https://github.com/teamrig/teamrig/commit/c465600433db10f743991490561d4b96c7963ed2))
* **permissions:** install syncs no allow rule for trim, whose prefix would approve trim apply and undo (T7480) ([e665705](https://github.com/teamrig/teamrig/commit/e665705cbd520a72104288f741f3d1b10e3b0aad))
* **register:** the description NOTE is one short line pointing to add's help (T7379) ([1ad7ec0](https://github.com/teamrig/teamrig/commit/1ad7ec0261eac6e049d176b26077e8138f5e0bb6))
* **secret-guard:** a key after a word that ends a clause or holds a hyphen is read as prose (T7305) ([f1cdfb8](https://github.com/teamrig/teamrig/commit/f1cdfb89260f6d6992d64dda6fdd7f24d9e8cb16))
* **terminals:** a host of one file is re-pinned and run on the bytes the check judges its pin by ([#2282](https://github.com/teamrig/teamrig/issues/2282)) ([0406ae7](https://github.com/teamrig/teamrig/commit/0406ae7219bf292847c38b3ec55de3e3dc833f88))
* **terminals:** a node host is refused until node can be held to the pinned files, at the one place every caller passes ([#2282](https://github.com/teamrig/teamrig/issues/2282)) ([61798c0](https://github.com/teamrig/teamrig/commit/61798c04fd7cd10ee1d4c5d5917411f48f112457))
* **terminals:** a pinned host runs in the folder of its copy, so no DLL loads from the folder teamrig was started in ([#2282](https://github.com/teamrig/teamrig/issues/2282)) ([ad4a5cf](https://github.com/teamrig/teamrig/commit/ad4a5cfb73b19778280c4453c1f37670887cfdfe))
* **worktree:** the credential helper names the kit launcher, and a stale teamrig line is re-wired (T5398) ([c8219f8](https://github.com/teamrig/teamrig/commit/c8219f80f57049fb6f077de10c6acbabd80b8459))


### Performance Improvements

* **cli:** the CLI start loads the git hooks port at its first use, keeping a guard's start at 250 files (T7021) ([a6b7d21](https://github.com/teamrig/teamrig/commit/a6b7d212be5341e47f0698c6ab97d0ef9a4d899e))

## [0.584.0](https://github.com/teamrig/teamrig/compare/teamrig-v0.583.0...teamrig-v0.584.0) (2026-12-19)


### Features

* **cli:** askWord asks a person for one of a few words, an empty line taking the first (T7020) ([4c810c9](https://github.com/teamrig/teamrig/commit/4c810c9ca71e05ccddce94b3ddb153a73b1b6d61))
* **delegation:** a grant may carry the owner key's proof, read in its own format 2 (T7417) ([986a782](https://github.com/teamrig/teamrig/commit/986a7827f91498f2c83b8a9070a461eae695a53b))
* **delegation:** every read checks a grant's owner proof (T7417) ([f313ffa](https://github.com/teamrig/teamrig/commit/f313ffac73ace54b6b61815351d49fed543c4eec))
* **delegation:** the owner's key signs a grant once one is enrolled (T7417) ([24b49e8](https://github.com/teamrig/teamrig/commit/24b49e848147688a6e81642e2d36c3f25ba49a00))
* **install:** an inputs step asks kit auto-update, the team's GitHub keys and owner key after the yes (T7020) ([8fed7b3](https://github.com/teamrig/teamrig/commit/8fed7b3a1f6f1f2ead0feb7d852bbbc1896d6b1f))
* **kit:** kit auto-update records a chosen off and tells it from never chosen, its write half reusable (T7020) ([efcaf79](https://github.com/teamrig/teamrig/commit/efcaf794b7a63bb339ffd800b87a7844ba9b29bf))
* **permissions:** teamrig trim runs on the read route after the security reviewer's verdict (T7480) ([25d7f17](https://github.com/teamrig/teamrig/commit/25d7f17ff90f708d13c44b1a0dfd3a07395f0afa))

## [0.583.0](https://github.com/teamrig/teamrig/compare/teamrig-v0.582.0...teamrig-v0.583.0) (2026-12-19)


### Features

* **cli:** teamrig trim prints the week trim as a dry run (T7480) ([2f6ad2c](https://github.com/teamrig/teamrig/commit/2f6ad2cbedf57976da85f3bf5765e2be010531ee))
* **config:** budget.weekTrim and budget.weekTrimDefault for the week trim (T7480) ([fd9a9dd](https://github.com/teamrig/teamrig/commit/fd9a9dde9f2947267dd58ab8cd99b6b33e91a6d0))
* **permissions:** teamrig trim stays prompt-judged until the security reviewer reads it as a route (T7480) ([a45c1fc](https://github.com/teamrig/teamrig/commit/a45c1fc2d99a0473dd221a6df31de83e6c80cf83))
* **register:** forecast the week's planned work and pick what a trim moves (T7480) ([b13e4ad](https://github.com/teamrig/teamrig/commit/b13e4ad86fb6c07e222095e57696e9db57d2e9d9))

## [0.582.0](https://github.com/teamrig/teamrig/compare/teamrig-v0.581.1...teamrig-v0.582.0) (2026-12-19)


### Features

* **ci:** kit-gate-cli runs the kit gate on this checkout's build against the pinned releases, the Windows user Path written back (T7071) ([6304c37](https://github.com/teamrig/teamrig/commit/6304c37e0189edeb61a399b3ffee4248c06e75ee))
* **ci:** the kit gate installs a release into a scratch kit home, upgrades from older ones and rolls back, every call through the launcher (T7071) ([a31ec7c](https://github.com/teamrig/teamrig/commit/a31ec7c5d26561b5102081e9fed50c124bbb87df))


### Bug Fixes

* **ci:** the kit gate says each step as it ends, with its seconds (T7071) ([210e46d](https://github.com/teamrig/teamrig/commit/210e46daa9ea8d9d2ddbfa95dfbc1bf31661e6a4))
* **ci:** the kit gate's team runs only on the AI CLIs every release in the run ships (T7071) ([adcdbb6](https://github.com/teamrig/teamrig/commit/adcdbb6787101274590f408f016d25be67cde89c))

## [0.581.1](https://github.com/teamrig/teamrig/compare/teamrig-v0.581.0...teamrig-v0.581.1) (2026-12-19)


### Bug Fixes

* **response-clock:** an assigned session is told first, as it answers the wait ([#1507](https://github.com/teamrig/teamrig/issues/1507)) ([614745b](https://github.com/teamrig/teamrig/commit/614745b86c50b1e024047a8f2fe1b0ce9dc7b471))
* **response-clock:** GH-LATE goes to the thread's own session first, the lead a window later ([#1507](https://github.com/teamrig/teamrig/issues/1507)) ([d7bf9b9](https://github.com/teamrig/teamrig/commit/d7bf9b9a40b75ac9265db802341bea739e991012))

## [0.581.0](https://github.com/teamrig/teamrig/compare/teamrig-v0.580.0...teamrig-v0.581.0) (2026-12-19)


### Features

* **cli:** a --team refusal says how to reach that team (T5215) ([ad16fb5](https://github.com/teamrig/teamrig/commit/ad16fb51f36c9561dce68cda6e733deb501c6757))
* **cli:** queue --light admits a step holding nothing until it steps back (T7350) ([d86a6b5](https://github.com/teamrig/teamrig/commit/d86a6b53708af0fea0a98a778590d5b68183123d))
* **config:** a memory block sets the audit's window and the reads that make a file of steps a procedure (T7279) ([8be130e](https://github.com/teamrig/teamrig/commit/8be130ef1ca1b9a5a89d62f610a3ec9a9eb1e7cf))
* **connectors:** a connector declares its older off switches, GitHub's TEAMRIG_GITHUB (T7104) ([a9936b3](https://github.com/teamrig/teamrig/commit/a9936b30a50dbbe6b42eb68ef94a38a91ca589c5))
* **delivery:** a step admitted away takes the whole host back only for its local work (T7350) ([f8825e7](https://github.com/teamrig/teamrig/commit/f8825e7230a3a132d8e98dc28ef4b6eadcdf045c))
* **host:** a title switch may name the settings object that sets each session's environment (T7019) ([3754420](https://github.com/teamrig/teamrig/commit/375442056eaf391e1adbfb21b3e2c04598d2f120))
* **install:** a restore step sets up the logon check and shortcut that bring the sessions back (T7019) ([42242db](https://github.com/teamrig/teamrig/commit/42242dbacd56c06ef4f8853732562d7cabf4261d))
* **install:** a status line step makes teamrig the status line of each AI CLI that draws one (T7019) ([33e8399](https://github.com/teamrig/teamrig/commit/33e8399cb589af37c0311c34c94e21029d56ec61))
* **install:** a tab title step leaves the tab's title to teamrig in each AI CLI that writes its own (T7019) ([d144103](https://github.com/teamrig/teamrig/commit/d1441036beb63e898a94270688725ae9053c06cf))
* **install:** an auto mode step syncs teamrig's allow rules in each AI CLI that keeps permission rules (T7019) ([fa4a5ba](https://github.com/teamrig/teamrig/commit/fa4a5ba6d6aac1f070678dfe65997e64290f5e13))
* **memory:** count each memory file's read calls in the window's transcripts, byte-capped, a malformed line skipped (T7279) ([4a8ee22](https://github.com/teamrig/teamrig/commit/4a8ee220a0af61f3988ba9b79a3abed4e3684a7c))
* **memory:** teamrig memory audit prints the memory files to prune, read-only, with a --json plan (T7279) ([13d59e1](https://github.com/teamrig/teamrig/commit/13d59e10c63fcc394bbae073cd8a38f2a6477af6))
* **memory:** the audit report prints text rows and a --json plan, each file name and index line escaped or withheld on a secret pattern (T7279) ([cce90e1](https://github.com/teamrig/teamrig/commit/cce90e120bffa1fc4bd7605b65fd6e9d19bfabb5))
* **memory:** the memory audit core finds stale, duplicate, one-off, procedure and unindexed files and orphan index lines (T7279) ([870fbc1](https://github.com/teamrig/teamrig/commit/870fbc13e1094f15db331f36f5e9942ac328f65c))
* **permissions:** a ship role call's merge form may run as a --light step (T7350) ([1f9d82a](https://github.com/teamrig/teamrig/commit/1f9d82a36de3ef1e8e97e24fc1006aa10188e4c4))
* **ship:** ship.ts merge steps back before every local work, so it runs as a --light step (T7350) ([6c7dcb5](https://github.com/teamrig/teamrig/commit/6c7dcb591a8484c653686f538841827d6687e22c))


### Bug Fixes

* **ci:** a git failure the repo tools handle prints nothing, so the boundaries check is quiet with no origin/HEAD (T7253) ([9884962](https://github.com/teamrig/teamrig/commit/98849628a74608975a6a4ab3a496b522ad60ad03))
* **ci:** the boundaries check measures each count at the --base commit, so no change records a fall (T7253) ([8f29d88](https://github.com/teamrig/teamrig/commit/8f29d88869c5eb150eb4956e75b7466b100fc0bc))
* **ci:** with no --base the boundaries check measures where HEAD leaves origin/HEAD (T7253) ([03b670a](https://github.com/teamrig/teamrig/commit/03b670ab45517eb4693ab6ccb140602c0a230c00))
* **cli:** a --team refusal names the variable to set in no shell's syntax (T5215) ([7c47537](https://github.com/teamrig/teamrig/commit/7c47537fd2844d7c313009037421b3a03d4514c5))
* **config:** a split child team copies its parent's memory block (T7279) ([8d74203](https://github.com/teamrig/teamrig/commit/8d742036390111d326774523e5396aaee2b89446))
* **hooks:** audit refuses an in-place Node upgrade hand step that does not say every session stops and ask first (T7364) ([055c229](https://github.com/teamrig/teamrig/commit/055c2297fa86e27a08ffff65c02427fd28286efc))
* **inbox:** a line to a session of a team moved to another machine is refused (T6572) ([fcb272a](https://github.com/teamrig/teamrig/commit/fcb272a5011822ab603d3ff324161021285e1f7c))
* **permissions:** memory audit stays off the read route until the security reviewer reads it (T7279) ([b5a3cfb](https://github.com/teamrig/teamrig/commit/b5a3cfb3d784448fc41f6680ffc0583f6d43d72a))
* **queue:** a parked step takes a declared older off switch from its dispatcher (T7104) ([104c81b](https://github.com/teamrig/teamrig/commit/104c81b93870f846d7631067a8b95aa3eb427347))
* **queue:** a parked step takes the machine's connector switches from its dispatcher, naming no tool (T7104) ([7dc2fdf](https://github.com/teamrig/teamrig/commit/7dc2fdfefa0331b738da1a145b79d4cc3880ed84))
* **queue:** read a parked step's environment back through its allow-list, with no code-loading names (T7104) ([accddd0](https://github.com/teamrig/teamrig/commit/accddd06ac05869aea7d48d577710d3e444c807a))
* **queue:** take the kit home from the dispatcher and keep only the named teamrig variables of a parked step (T7104) ([a01cbe5](https://github.com/teamrig/teamrig/commit/a01cbe5f9a82a0ea82733c953dda0654b0ef7f0c))
* **queue:** take the shell and config-folder names from the dispatcher (T7104) ([d70a436](https://github.com/teamrig/teamrig/commit/d70a4369070c502cd20bdeaba806eb4b89462997))
* **restore:** a tab reopened while held on the usage limit keeps its stop and comes back idle (T6924) ([267c450](https://github.com/teamrig/teamrig/commit/267c45074aab4860b4371dcca5ea0bebe4c3da87))
* **wake:** the usage-limit resume tells the tab to re-check what it left running (T6924) ([30f2309](https://github.com/teamrig/teamrig/commit/30f23096e7fd8f556286790f9680e79981f58cc5))


### Performance Improvements

* **cli:** node-main loads the few-command ports at their first call (T7036) ([7f67894](https://github.com/teamrig/teamrig/commit/7f67894ff2d4109e7342df3144a881b608cab60f))
* **composition:** ports that load their module at their first call (T7036) ([7c9200e](https://github.com/teamrig/teamrig/commit/7c9200e3ad3882615e307c562f58284a02f11dc7))

## [0.580.0](https://github.com/teamrig/teamrig/compare/teamrig-v0.579.0...teamrig-v0.580.0) (2026-12-18)


### Features

* **budget:** a transcript's tool call lists the files it edits, as the host's shape reads it (T5588) ([c668900](https://github.com/teamrig/teamrig/commit/c668900ef3a18cd144d1eab9f3633c5dcb37f430))
* **cli:** give a run's tool-call shape and skill folders where its host tells them (T5588) ([0d80819](https://github.com/teamrig/teamrig/commit/0d80819acb5773afc1f889bab0624886d1b0cc07))
* **cli:** teamrig install --ask asks the yes and says it by exit 10, writing nothing (T7155) ([4ef0f5a](https://github.com/teamrig/teamrig/commit/4ef0f5afcceac2df406497d600d213879aa57464))
* **core:** a folder privacy port judges who else can read a folder, per OS (T7171) ([804526e](https://github.com/teamrig/teamrig/commit/804526ead24b058d4484c85bc2f85fe7136d76eb))
* **doctor:** flag a kit home another account can read, with the line that closes it (T7171) ([b99672c](https://github.com/teamrig/teamrig/commit/b99672c8f0a5012d5241d298c28dbf4f27a4d8d5))
* **hooks:** a session of a team marked moved starts with a MOVED note, so it takes no task here (T6527) ([161c65f](https://github.com/teamrig/teamrig/commit/161c65fef82c4e18fc388413c1720b599000a69e))
* **host-lock:** a step's share names its run limit and its status file, and the set-aside shares can be listed (T3364) ([d6e210f](https://github.com/teamrig/teamrig/commit/d6e210f08c9d3c464c94e5a3c84871965a1df102))
* **hosts:** a host's paths tell the skill a file is in (T5588) ([86a6fe3](https://github.com/teamrig/teamrig/commit/86a6fe3cb4b8f6de00a4bc48c95fb72008e847b3))
* **install:** npx teamrig install stages the release and lets it ask the one yes in the terminal (T7155) ([4c9728f](https://github.com/teamrig/teamrig/commit/4c9728f2d09e3e1d10f176e62150f06460d8be1b))
* **queue:** `teamrig queue --json` prints the host queue as one JSON object (T3364) ([282add9](https://github.com/teamrig/teamrig/commit/282add99251db256b0468118d1ff2299eb425f02))
* **queue:** a queued step's ledger records take its ticket's id and name its detached run (T3364) ([148729d](https://github.com/teamrig/teamrig/commit/148729dfcb66f6a7d84e3ad83ac05c0d56d6cecd))
* **queue:** build the queue's JSON view from what the host lock, the runs and the ledger hold (T3364) ([924841e](https://github.com/teamrig/teamrig/commit/924841e053dff3c951c227751c732ff21b6c67ba))
* **serve:** refuse to start in a kit home another account can read (T7171) ([3573ba7](https://github.com/teamrig/teamrig/commit/3573ba70096375bcf3e1e208610d56514b79f450))
* **ship:** a merge writes its pull request and each read of its checks to its step status file (T3364) ([96908d0](https://github.com/teamrig/teamrig/commit/96908d056ad76e3e0d535e91a770ba50b739d76c))


### Bug Fixes

* **cli:** load the folder privacy port at its first use, so a guard's start stays under its file ceiling (T7171) ([4a3bc5c](https://github.com/teamrig/teamrig/commit/4a3bc5c310d5f6e9fbf1621685b7c474b87cc8b0))
* **cli:** serve's ports and folder privacy load at their first use through one tested module (T7171) ([6015d8c](https://github.com/teamrig/teamrig/commit/6015d8c2963efc07c21b34df95d81387b7aba337))
* **hooks:** a project skill file matches in any case where the filesystem ignores case (T5588) ([8ea0288](https://github.com/teamrig/teamrig/commit/8ea0288c9113ac95467d74d7eeff7ea5dea173f3))
* **hooks:** the dropped skill edit check reads edits and skill folders through the host's ports (T5588) ([763c9de](https://github.com/teamrig/teamrig/commit/763c9deb456e3b47374725bb6ad77f677aae042e))
* **hooks:** the moved fact lives with the start note, so the tool-end hook loads no file more (T6527) ([cf96f85](https://github.com/teamrig/teamrig/commit/cf96f85ea6a39c216240ac8864d7a56e03a14ebb))
* **install:** the bootstrap checks the clone's commit before running any of its code (T7155) ([4569bb9](https://github.com/teamrig/teamrig/commit/4569bb9542da166e83fafdedcc3385fc5bd75570))
* **install:** the install --ask run on the person's terminal is marked shown on purpose (T7155) ([feb7421](https://github.com/teamrig/teamrig/commit/feb74214ec752609d106069ef373dcb62fc9a791))
* **queue:** --json refuses every flag but the caller, so a step flag queue gains later is refused too (T3364) ([f8b26a5](https://github.com/teamrig/teamrig/commit/f8b26a5ecf752c8bfe987e14c35eaf6301624884))
* **queue:** queue --json orders the line by main's line admission, reading the team config as every lock does (T3364) ([669a3b0](https://github.com/teamrig/teamrig/commit/669a3b08a53d0f27972f19772da68d139f8b82fc))
* **queue:** the JSON view names a small step's label, moves its run limit by time set aside, and finds its run by its ticket (T3364) ([03c5c43](https://github.com/teamrig/teamrig/commit/03c5c430e3f087b69d9d1e783db0df39711bcbec))
* **secret-guard:** a key in the middle of a prose line is judged by its one word, not the rest of the line (T7305) ([82e5353](https://github.com/teamrig/teamrig/commit/82e53537639f0fdbc0629596a953a4c020ccb416))
* **serve:** escape a quote in the printed chmod line, and two layout nits (T7171) ([16b625f](https://github.com/teamrig/teamrig/commit/16b625f283ad9a32e776e4780284fbacb0da91ce))
* **skills:** the scorecard counts the skill edits the host reads, a patch's and a MultiEdit's too (T5588) ([c27f935](https://github.com/teamrig/teamrig/commit/c27f935677ffb3027346989f07622a07eb69e315))

## [0.579.0](https://github.com/teamrig/teamrig/compare/teamrig-v0.578.1...teamrig-v0.579.0) (2026-12-18)


### Features

* **chat:** core notice rules, the chat config and its check flags ([#2806](https://github.com/teamrig/teamrig/issues/2806)) ([96df0e2](https://github.com/teamrig/teamrig/commit/96df0e22233dd46d8a480691b77a81d440ec30fb))
* **config:** pluginDirs names the plugin folders each session loads ([acd8840](https://github.com/teamrig/teamrig/commit/acd8840a71da58db4090c29316f96808cff5d5c6))
* **install-guard:** a guarded place may be kept whole, every name in its folder ([#3037](https://github.com/teamrig/teamrig/issues/3037)) ([4c71c3d](https://github.com/teamrig/teamrig/commit/4c71c3d4725bc83c84a13a12aa48a948763bc6e8))
* **install-guard:** refuse a session's write in a plugin folder the config loads ([#3037](https://github.com/teamrig/teamrig/issues/3037)) ([62777be](https://github.com/teamrig/teamrig/commit/62777be102c5b6d67381d23bd5c2dee06bcb6204))
* **interface:** teamrig read serves usage, the budget --usage cuts at once, interface 1.22 ([#3114](https://github.com/teamrig/teamrig/issues/3114)) ([ac026d1](https://github.com/teamrig/teamrig/commit/ac026d13edf57c1e1e9d28725d86bbb9d25bd11f))
* **interface:** the usage document serves at most 20 rows a cut and its folded rest, in weighted W ([#3114](https://github.com/teamrig/teamrig/issues/3114)) ([8e74730](https://github.com/teamrig/teamrig/commit/8e747301a46bad1a487b609499199d7e6c345499))
* **team-move:** team import --undo names the tasks the team added since the import (T6524) ([4ec408c](https://github.com/teamrig/teamrig/commit/4ec408cb1f59ae89c3e362956ab5292366de3d8e))


### Bug Fixes

* **chat:** check each whole message before it goes, bound a digest, and act on unknown and refused marks ([#2806](https://github.com/teamrig/teamrig/issues/2806)) ([d3b5284](https://github.com/teamrig/teamrig/commit/d3b5284a7d5b1a6c0b3b4619e707d2f9b7ce5e4f))
* **chat:** read the outbox and table rows whole, and say when the outbox is lost ([0aeaa03](https://github.com/teamrig/teamrig/commit/0aeaa03d37f12110ff71aa2b936c8f98c35eee4f))
* **config-guard:** pluginDirs is owner-gated, since it chooses the hooks every session runs ([131e2b9](https://github.com/teamrig/teamrig/commit/131e2b9505146231120e7d3bd8c45ec6f0bd069e))
* **config:** pluginDirs reads ~/ as the home folder, as every path key the parser takes from there ([14d00db](https://github.com/teamrig/teamrig/commit/14d00db0996bfd0c664b71611968a9241c9a410f))
* **config:** the schema bounds pluginDirs items as the parser does ([ab70de0](https://github.com/teamrig/teamrig/commit/ab70de02513a00be42261e0276d75d54383143eb))
* **install-guard:** a config that does not load keeps guarding the plugin folders its raw JSON names ([#3037](https://github.com/teamrig/teamrig/issues/3037)) ([6e01f6e](https://github.com/teamrig/teamrig/commit/6e01f6e7b3a6b340818d80a664a6ef70619f8e48))
* **install-guard:** a team whose kit cannot be opened keeps guarding the plugin folders its config file names ([#3037](https://github.com/teamrig/teamrig/issues/3037)) ([8767be9](https://github.com/teamrig/teamrig/commit/8767be980dc3f9e6e13366107454811eadbe14b8))
* **interface:** the usage document names each session field it serves ([#3114](https://github.com/teamrig/teamrig/issues/3114)) ([dcc80ec](https://github.com/teamrig/teamrig/commit/dcc80ec0d21a10d226a3c537f5e925ddd40d0085))
* **interface:** usage stays valid until today's UTC day ends ([b255079](https://github.com/teamrig/teamrig/commit/b25507938f72fad3fcae8988daaefb70d7641eb6))
* **push-guard:** read every GNU parallel entry point and parset's names word (T7330) ([fa1f9ce](https://github.com/teamrig/teamrig/commit/fa1f9ce80bc923e98b59a8abd38277b2ede22984))
* **wake:** rush poke, day-start wake and restart check name no work the WIP rule holds (T6549) ([4875b03](https://github.com/teamrig/teamrig/commit/4875b03e2ad0b09e7fe59767e59d276b207dca07))

## [0.578.1](https://github.com/teamrig/teamrig/compare/teamrig-v0.578.0...teamrig-v0.578.1) (2026-12-18)


### Bug Fixes

* **push-guard:** a config it cannot read names git's exit code and first error line (T3148) ([fab7fa2](https://github.com/teamrig/teamrig/commit/fab7fa2e2a3d655138dd94069a96a921fde35f4b))
* **push-guard:** a doubt found in quoted text bash may read again says so (T3148) ([59c4f7f](https://github.com/teamrig/teamrig/commit/59c4f7fca4e6a027905a9edef79e83aea4fc5310))
* **push-guard:** a for loop over literal words is read once per word (T3148) ([1e058e9](https://github.com/teamrig/teamrig/commit/1e058e9f2b4e0acc8e02ce8023023ddd3dd6c936))
* **push-guard:** a function body defined after a keyword, as in a loop, resolves nothing past a cut (T3148) ([0a8de7c](https://github.com/teamrig/teamrig/commit/0a8de7c7af1960026dc6b605b26222aa4f9afcf8))
* **push-guard:** a function body is unresolved when a call may carry other bindings (T3148) ([1e7e43e](https://github.com/teamrig/teamrig/commit/1e7e43eb2f5d11e17d4b0986ab066696cd1fe277))
* **push-guard:** a function body sees the bindings that ran before its definition (T3148) ([cbe014e](https://github.com/teamrig/teamrig/commit/cbe014e697364cfc10069277aefb0f26eb973c38))

## [0.578.0](https://github.com/teamrig/teamrig/compare/teamrig-v0.577.0...teamrig-v0.578.0) (2026-12-18)


### Features

* **github:** the design form asks for Tests and proof and Interfaces, both required (T7254) ([7704cfb](https://github.com/teamrig/teamrig/commit/7704cfb509d2c2694c3f8b1ed48fe5c3e19d7b90))
* **issues:** taking the design label off refuses a body lacking its Tests and proof or Interfaces section (T7254) ([5e569bd](https://github.com/teamrig/teamrig/commit/5e569bd0eda11710273067d789d2b8d3b2508448))
* **pipeline:** a freeze held by a process ends when that process does (T2597) ([6f7f604](https://github.com/teamrig/teamrig/commit/6f7f6046af57a4d8f5eb6ec98fd8c53087ce0fb2))
* **pipeline:** freeze --while -- &lt;command&gt; holds the pipeline while it runs (T2597) ([8d4373e](https://github.com/teamrig/teamrig/commit/8d4373ef57b58d0786fff96ffba51051ad25a327)), closes [#928](https://github.com/teamrig/teamrig/issues/928)
* **sessions:** a leader's hold on its group, logged with a required end (T6838) ([94586d0](https://github.com/teamrig/teamrig/commit/94586d013214c085d92b6a0cc2cf049cf2e3fc96))
* **sessions:** teamrig hold holds a leader's group until a time, with its reason, or ends it (T6838) ([fd3cc42](https://github.com/teamrig/teamrig/commit/fd3cc42335f03ef4cf4905ed6cbb2f4cb0d405b1))


### Bug Fixes

* **guards:** judge the command pipeline freeze --while runs after its -- (T2597) ([b60e745](https://github.com/teamrig/teamrig/commit/b60e745a0161568b0afb467635980a8c63214220))
* **idle:** the idle pass neither wakes nor reopens a session under its leader's hold for work, an urgent line still reopening one (T6838) ([3a6f155](https://github.com/teamrig/teamrig/commit/3a6f155ce25372c79fe2a76f4e94d03058d30b41))
* **secret-guard:** an escaped line break or tab ends a variable's plain value (T7294) ([e3e92be](https://github.com/teamrig/teamrig/commit/e3e92bed625871e3be4db08ada3b4709b3d3ebe0))

## [0.577.0](https://github.com/teamrig/teamrig/compare/teamrig-v0.576.1...teamrig-v0.577.0) (2026-12-17)


### Features

* **cli:** teamrig overview opens with one line per group on a team with sub-leads (T7252) ([83387c2](https://github.com/teamrig/teamrig/commit/83387c2244f790a1512470e83a9fa0f9c9e581c8))
* **cli:** teamrig who lists a team with sub-leads as its lead tree (T7252) ([bb8f44b](https://github.com/teamrig/teamrig/commit/bb8f44b1e38677cc3096217af328e151f33ce9c5))
* **config:** the lead tree lists its sessions top-down, direct reports before each group (T7252) ([ccd9e47](https://github.com/teamrig/teamrig/commit/ccd9e476c3a28d69457d1cfc2f8535a5d6e2a9c0))
* **github:** the gh runner takes one sub-issue off its parent (T3155) ([d3cf2c8](https://github.com/teamrig/teamrig/commit/d3cf2c8b333c827626d6ceea886d7f8b4585af95))


### Bug Fixes

* **issues:** a task planned after another shows its status label (T3155) ([8445303](https://github.com/teamrig/teamrig/commit/84453034f293e9ff3eee435f3d0dfa1e5c5e234a))
* **issues:** a tracker's sub-issue take-off is a capability (T3155) ([402af3b](https://github.com/teamrig/teamrig/commit/402af3bf808f0cc43af286688872236859f3dd17))
* **issues:** links make a feature's parts its sub-issues, other after edges only blockers (T3155) ([7558453](https://github.com/teamrig/teamrig/commit/7558453fc3185a5d0701cb640ccb16d1f44dfa1d))

## [0.576.1](https://github.com/teamrig/teamrig/compare/teamrig-v0.576.0...teamrig-v0.576.1) (2026-12-17)


### Bug Fixes

* **restore:** a restore skips a team session that already runs, opening no tab its launch refuses ([b97eec0](https://github.com/teamrig/teamrig/commit/b97eec0272f39873dd8a1523d944708aa9f52710))
* **restore:** only a team session's newest conversation reopens after a restart ([0319a53](https://github.com/teamrig/teamrig/commit/0319a53b722c40bd393fedd50abc3c9d75839b2f))
* **team-move:** team export judges a file by the write-time secret shapes, not the register's prose shape (T6722) ([fb042b9](https://github.com/teamrig/teamrig/commit/fb042b95a5a888ad4e1ada1cd4e1a6002acc4a82))

## [0.576.0](https://github.com/teamrig/teamrig/compare/teamrig-v0.575.0...teamrig-v0.576.0) (2026-12-17)


### Features

* **delegation:** grant, revoke and list the owner's delegated classes (T2879) ([68d8e32](https://github.com/teamrig/teamrig/commit/68d8e32a377fe5d43bd96dd87e3d75fd1c851296))
* **delegations:** a grant's conditions doc is a local absolute path, on write and read (T2879) ([321b428](https://github.com/teamrig/teamrig/commit/321b42860c8fd85108a0bd27e6dd961ac49368cb))
* **delegations:** the log of the owner's grants, folded with read-time checks (T2879) ([4052d20](https://github.com/teamrig/teamrig/commit/4052d20dd429e55c69b2d599c6731e363e7aeccc))
* **doctor:** the lead start counts the clause an active grant adds (T2879) ([901c5ba](https://github.com/teamrig/teamrig/commit/901c5ba839d4b8e55e41afad8ea3dbdc9b63c3d4))
* **permissions:** delegation list joins the read route and the synced allow list (T2879) ([8bd45f0](https://github.com/teamrig/teamrig/commit/8bd45f0ca431a42f5fd063be1664d546efb1b058))
* **redactor:** read a YAML or JSON map's NAME: value as an env assignment (T2957) ([bc04246](https://github.com/teamrig/teamrig/commit/bc042462310993eb51ef76e98b45e2180af29ca8))
* **rules:** name a delegate as the approver while the owner holds a class delegated (T2879) ([42fb56c](https://github.com/teamrig/teamrig/commit/42fb56cb80f9c76a92302e605c8d68ba25693390))


### Bug Fixes

* **config-guard:** judge a line of teamrig record commands without its prose (T6785) ([87be3d0](https://github.com/teamrig/teamrig/commit/87be3d0395a5b700c9f3df098cf815b17a11d0dc))
* **delegation:** grant's help names the host's agent mark, not one AI CLI's variable (T2879) ([8a9f8e6](https://github.com/teamrig/teamrig/commit/8a9f8e60dff727be5943ab3a6efa23a55045cc2c))
* **delegations:** a grant dated ahead of now is invalid on read (T2879) ([4c93bf8](https://github.com/teamrig/teamrig/commit/4c93bf8a622ec61883ef513444eca1c5ddf7cf45))
* **delegations:** never delegate permissions or budget in any spelling, nor a security gate (T2879) ([4fce3cb](https://github.com/teamrig/teamrig/commit/4fce3cbf3ae587d2336b405b5dd3e07e41c8427b))
* **delegations:** print log text through printable, and check evidence names on read (T2879) ([890c13f](https://github.com/teamrig/teamrig/commit/890c13fab5980ed4e13544ec503eb657518f2652))
* **guards:** read a record line's prose only where the line itself writes each teamrig command, judging a redirection target as written (T6785) ([c42cff2](https://github.com/teamrig/teamrig/commit/c42cff2eab388d2d8c80f516277c33047e6c4518))
* **install-guard:** judge a line of teamrig record commands without its prose (T6785) ([f322dd3](https://github.com/teamrig/teamrig/commit/f322dd3a62aa8228485986347997e5f5b69ecb8b))
* **pass-record-guard:** judge a line of teamrig record commands without its prose (T6785) ([65f367a](https://github.com/teamrig/teamrig/commit/65f367a3a74acb15e09ede325ac5810e2e815270))
* **push-guard:** read a teamrig record command's prose as stored text only where bash never reads it again (T6785) ([5284b87](https://github.com/teamrig/teamrig/commit/5284b873ceb737cfdd40df027a3020ceeef8955b))
* **push-guard:** read a teamrig record command's quoted prose as stored text (T6785) ([f4fc657](https://github.com/teamrig/teamrig/commit/f4fc657d5b84e86ebbe7aa87b037f96dd40790be))
* **redactor:** a block map's bare value runs to its first blank, keeping what YAML keeps inside it (T2957) ([c3198a1](https://github.com/teamrig/teamrig/commit/c3198a1952198a3112a95efa1cbad14b260d0512))
* **redactor:** a block map's value runs to its line's end, opens with any character, and compact JSON's counts (T2957) ([db991d1](https://github.com/teamrig/teamrig/commit/db991d13ebdcac0ccf8b89e04d045cea1849f811))
* **redactor:** name a CI workflow expression without naming a tool (T2957) ([8f7aaaa](https://github.com/teamrig/teamrig/commit/8f7aaaacb3617d56e2e893b51503bbe279d1a1f7))
* **secret-guard:** a line that only writes text may name a saved credential (T6785) ([abf8a0c](https://github.com/teamrig/teamrig/commit/abf8a0ce626e7067aeb785c410f758634b6d1064))
* **secret-guard:** judge a git grep pathspec by the tracked files git picks (T6785) ([758bcb5](https://github.com/teamrig/teamrig/commit/758bcb51262d0ea8471686f34c42f6a9c72c1631))
* **secret-guard:** judge a Grep glob by the files it picks (T6785) ([3dd52a8](https://github.com/teamrig/teamrig/commit/3dd52a828e774e4bbb41ea1192b3e061030fe032))
* **secret-guard:** read the wildcards of a path git takes as git does, a leading dot included (T6785) ([792b000](https://github.com/teamrig/teamrig/commit/792b000d14d242997139426e07ae9b9f0aa7028e))
* **secret-guard:** refuse a Grep glob that names its secret file outright with no walk (T6785) ([256ca89](https://github.com/teamrig/teamrig/commit/256ca8951798d82f428374ecd9e3efe7f60757e6))
* **secret-guard:** settle a git grep pathspec by git's pick only on a line of repository searches alone (T6785) ([05a7748](https://github.com/teamrig/teamrig/commit/05a7748769ba8bea2238a07b4d71e5bbd20dc250))

## [0.575.0](https://github.com/teamrig/teamrig/compare/teamrig-v0.574.0...teamrig-v0.575.0) (2026-12-17)


### Features

* **cli:** key add and key remove, and channel stable|preview --yes, run only where the person runs them (T5234) ([6425f0b](https://github.com/teamrig/teamrig/commit/6425f0ba664c01d0c0ddf07c6e0b5239b79099f7))
* **delivery:** a rush's goal steps pass every class's turn in the host line (T2839) ([c4d660b](https://github.com/teamrig/teamrig/commit/c4d660b778c9636842a814589d9be84c53db458e))
* **hooks:** the exec guard refuses a tool call running key add or key remove (T5234) ([50145ad](https://github.com/teamrig/teamrig/commit/50145add131311f8fc8236f327895ad45a5608e2))
* **register:** a top task's later due follows its blocker, or says why (T6721) ([f60e189](https://github.com/teamrig/teamrig/commit/f60e189ad44557673f6d4174207cb618792d42c5))
* **register:** routed goal work and review waits wake at once in a rush (T2839) ([0eeb1a9](https://github.com/teamrig/teamrig/commit/0eeb1a9db503d4498433f886628aac6988b0bedf))
* **wake:** decide when routed work of a rush wakes its receiver (T2839) ([860c7d2](https://github.com/teamrig/teamrig/commit/860c7d2d99681ab0a62728b68d161035cb23ec84))


### Bug Fixes

* **register:** T6721 specs read a bare day's end; start spec gives --why ([b4317db](https://github.com/teamrig/teamrig/commit/b4317db688a0b2d376c654c1f59542529bad47a0))
* **secret-guard:** a PowerShell static call passes its arguments on unless it is one known only to answer about them (T2961) ([4574616](https://github.com/teamrig/teamrig/commit/45746167d3cd04696c2f953de9b33ba335d024ca))

## [0.574.0](https://github.com/teamrig/teamrig/compare/teamrig-v0.573.0...teamrig-v0.574.0) (2026-12-17)


### Features

* **register:** a design item type, typed as a design issue and a docs branch (T7233) ([2b1c900](https://github.com/teamrig/teamrig/commit/2b1c9009566c1dbfd06b5a240cad5adbe105fc6f))
* **register:** a design task keeps its type once an approval is asked or given (T7233) ([3b8d581](https://github.com/teamrig/teamrig/commit/3b8d581ff830c156468badd7ba83c02a720cf082))
* **register:** a design task names the file its text is in, --design-file (T7233) ([65c6ca4](https://github.com/teamrig/teamrig/commit/65c6ca4ede4bf3510f62d5327c8543155b4b499f))
* **register:** a design-titled task is asked to be marked a design (T7233) ([392d0bc](https://github.com/teamrig/teamrig/commit/392d0bc31d16f94e4e3301753cf8a793e55703f7))
* **sync:** a design-labelled issue's task is a design task (T7233) ([9851c5b](https://github.com/teamrig/teamrig/commit/9851c5b75b9f6b873570c2540d1d28f9e39d9df6))


### Bug Fixes

* **hooks:** Claude Code's fork start reaches the core as forked, and a fork keeps the carried jobs record (T6890) ([8e76c91](https://github.com/teamrig/teamrig/commit/8e76c9150ca54b25e58a8c7ce8d4a53e95f7a813))
* **hooks:** the title a host gives a fork is not read as a rename, so the tab gets its session's name back (T6890) ([ce3048a](https://github.com/teamrig/teamrig/commit/ce3048a9e1e0212056f59bdc10a64b3974e46ae1))
* **issues:** issue open assigns a design issue it opens to the design assignees (T7255) ([1513a98](https://github.com/teamrig/teamrig/commit/1513a98e24dd525d9b19c50df35dd6b792cd30bb))
* **issues:** issue open's help names the design assignees without the tracker's key (T7255) ([a471879](https://github.com/teamrig/teamrig/commit/a471879a9865385a88d4b4fc768486a3165af473))
* **issues:** the status push assigns the design assignees to a design issue its finished task holds (T7255) ([46f6e61](https://github.com/teamrig/teamrig/commit/46f6e617007849f78c00a90e89e83d59423efd08))

## [0.573.0](https://github.com/teamrig/teamrig/compare/teamrig-v0.572.0...teamrig-v0.573.0) (2026-12-16)


### Features

* **audit:** a Node hand step loads only node: built-ins by a literal, and its run-other-code calls are named ([#2201](https://github.com/teamrig/teamrig/issues/2201)) ([52cb3d9](https://github.com/teamrig/teamrig/commit/52cb3d9a2860ff08b8595e6f36721cce2d3a2650))
* **automode:** the code host role line carries the owner's grant, a long --comment and the daily cap (T4182) ([b934556](https://github.com/teamrig/teamrig/commit/b934556281db25e251477cf5f599e25558eb0acd))
* **automode:** the role line covers a long --comment only as one literal argument of that one close call (T4182) ([bba09ea](https://github.com/teamrig/teamrig/commit/bba09eaf2ac9c8d72be6f5e0c09b8a406e406202))
* **hand-step:** a hand step may be a Python or Node file, each with its own isolated run line ([#2201](https://github.com/teamrig/teamrig/issues/2201)) ([876798c](https://github.com/teamrig/teamrig/commit/876798cf5344641f3a17f004a219b2807e17f87b))
* **hooks:** a tokenizer tells a Node hand step's loads from its strings and comments, and names its run-other-code calls ([#2201](https://github.com/teamrig/teamrig/issues/2201)) ([4bc0424](https://github.com/teamrig/teamrig/commit/4bc0424831ae4c503055010459281753b7d11bba))
* **host:** a host names the steps that uninstall a plugin (T7018) ([7d1a77a](https://github.com/teamrig/teamrig/commit/7d1a77a7dbe13c3d4138b19de2c385f9c219b8b0))
* **install:** a task UI step docks the pane or fetches the standalone UI (T7018) ([ff540d3](https://github.com/teamrig/teamrig/commit/ff540d3b34b04783869293bec37ed4f12184a47a))
* **roles:** roles revoke rewrites the installed auto mode lines, so a revoked role's holder loses its line at once (T4182) ([aaafb51](https://github.com/teamrig/teamrig/commit/aaafb510b165fcd7ccf7907c6512e435b9a30c2e))


### Bug Fixes

* **hooks:** the Node step reader ends a number where Node does, notes every run-code name, and refuses require.main (T5149) ([d4e1839](https://github.com/teamrig/teamrig/commit/d4e1839712afb40afbe5ce041478aa126d7e43eb))
* **hooks:** the Node step reader reads ++/-- and header-closing ) apart from a regex, and refuses a / after } (T5149) ([d1c0ced](https://github.com/teamrig/teamrig/commit/d1c0ced013f352ad0846672910ca9e74d2d3343a))
* **hooks:** the Node step reader refuses regex literals, non-ASCII, lone CR, HTML-like comment markers and the CommonJS loader names (T5149) ([f7be60c](https://github.com/teamrig/teamrig/commit/f7be60c7bb238c27ad36f4fff002e83b3d11cc41))
* **kit:** the pane marketplace's comment names no tool (T7018) ([2f42162](https://github.com/teamrig/teamrig/commit/2f4216286591ba57d5e5e173d18792cc43ee536a))

## [0.572.0](https://github.com/teamrig/teamrig/compare/teamrig-v0.571.1...teamrig-v0.572.0) (2026-12-16)


### Features

* **automode:** a line for the GitHub role's replies, closes, labels and status push (T5645) ([d2b7803](https://github.com/teamrig/teamrig/commit/d2b78033d6bcaa43acde694af23cd05d0cc37f5e))
* **kit:** kit update accepts a release signed under the repository's old or new name, held to its ID (T7201) ([0aedb78](https://github.com/teamrig/teamrig/commit/0aedb787db5aa158c8c5b80f8c7dcdb96484c15e))


### Bug Fixes

* **config:** the priorities rename names NEXT_RELEASE, which the release workflow stamps (T2851) ([0af1f5f](https://github.com/teamrig/teamrig/commit/0af1f5f4f30784ff8f41e707d0999864ea985f6d))
* **kit:** a session start loads the speed cache seed only when it changes the install (T7214) ([adfa3ca](https://github.com/teamrig/teamrig/commit/adfa3ca081bb905eb0bd063cd68c6e7b0ba7a413))
* **kit:** teamrig seeds the launcher speed cache while the install mark is lifted (T7214) ([249ad78](https://github.com/teamrig/teamrig/commit/249ad785a8039e94c37a86746f8f2373c5b10033))
* **open:** a session of a team moved to another machine is never opened, from any team of the tree (T6529) ([5ab9773](https://github.com/teamrig/teamrig/commit/5ab97734ca82002f9781b548e50a2aab74b6ba6e))


### Performance Improvements

* **kit:** the launcher stats and hashes listed files 32 at once (T7214) ([6faa05d](https://github.com/teamrig/teamrig/commit/6faa05dfc297cc5538978b4bd387cea00afec4f1))

## [0.571.1](https://github.com/teamrig/teamrig/compare/teamrig-v0.571.0...teamrig-v0.571.1) (2026-12-16)


### Bug Fixes

* **rules:** rule 7 tells sessions to queue and merge with --detach, so no CLI process waits per step (T4164) ([ed848b8](https://github.com/teamrig/teamrig/commit/ed848b8431acbc84a34eff7a1ec576fa0d6d48b6))

## [0.571.0](https://github.com/teamrig/teamrig/compare/teamrig-v0.570.0...teamrig-v0.571.0) (2026-12-16)


### Features

* **check:** flag OVERLAP on two in-progress tasks sharing files or an area (T3190) ([e00fedc](https://github.com/teamrig/teamrig/commit/e00fedc1db1246bcdca2ca4968e511a68d438317))
* **check:** OVERLAP on each task of the pair, so both owners' starts show it ([4d0c2a4](https://github.com/teamrig/teamrig/commit/4d0c2a4c9605f5f3b1d1b35284c902d635df1ae7))
* **ci:** a casts check names each cast, non-null assertion and any in the repo's TypeScript (T7189) ([33023de](https://github.com/teamrig/teamrig/commit/33023def27b4bf04e39aa6924db188382f21c2c1))
* **config:** delivery.queue.waitOnAfter and afterAlertMinutes (T3461) ([b8b4ec9](https://github.com/teamrig/teamrig/commit/b8b4ec91a9f5aed6c0d46ec2610ce621d3e36ce7))
* **config:** the area map names the area labels holding a path ([0995762](https://github.com/teamrig/teamrig/commit/0995762dfaba85340e23f391d6b9e9eb5ff86256))
* **github:** edit a posted comment through two allowlisted gh calls (T5081) ([8ff415b](https://github.com/teamrig/teamrig/commit/8ff415b3535bf5b569e39aaf6a254a0bcf52c042))
* **host:** paths port names the other setup files a host loads ([a965023](https://github.com/teamrig/teamrig/commit/a9650232585078caec67d4d6f14451d15ef213db))
* **intake:** the reply names the team's open work in the pull request's files or areas (T3190) ([98d24bd](https://github.com/teamrig/teamrig/commit/98d24bda3824a2bb1c09d06ba4f57bfe7f64c012))
* **issue:** issue edit --comment &lt;id|link&gt; [--yes] replaces a posted comment (T5081) ([6a79632](https://github.com/teamrig/teamrig/commit/6a79632687de0a32c3c53a287bd1d0b7ee709907))
* **issues:** a tracker may edit a posted comment, guarded as every thread write (T5081) ([ffe5ae9](https://github.com/teamrig/teamrig/commit/ffe5ae9d40e111453459483d04ef613174a6893f))
* **issues:** a voice check finds a public reply naming the team's sessions or their waits (T6877) ([bdc7796](https://github.com/teamrig/teamrig/commit/bdc7796815f75c5c7ba00e4fe03698b58d416714))
* **issues:** edit a posted comment, only one the access wrote, a dry run until confirmed (T5081) ([0fb74c1](https://github.com/teamrig/teamrig/commit/0fb74c117d8f182a318e519c1e1dfde8d8ac9524))
* **jira:** edit a posted comment on the issue's own comment path (T5081) ([2570528](https://github.com/teamrig/teamrig/commit/25705289d749a1b23607f5e933e6964592b7c5ef))
* **launch:** sessions open pull requests with teamrig's footer, and commits.coAuthor drops the host's credit ([#1455](https://github.com/teamrig/teamrig/issues/1455)) ([2a0f720](https://github.com/teamrig/teamrig/commit/2a0f720d08b00476ef07125e0227a5fd100e1d0e))
* **overlap:** name the live tasks sharing a file or an area with a task ([bcc2ae0](https://github.com/teamrig/teamrig/commit/bcc2ae054d115c82d988d5491f13dbf36f716506))
* **overlap:** name the work sharing any set of files, not only a task's own ([be0d742](https://github.com/teamrig/teamrig/commit/be0d7424b731f01f770ea2dda70d47acec86c886))
* **overlap:** read what each task's branches change from its worktrees ([798b88a](https://github.com/teamrig/teamrig/commit/798b88a67bd643dc9bb30d1ac088b6c0d182d54b))
* **permissions:** teamrig overview is a read route, as it reads only the team's local files (T6912) ([8ce98fd](https://github.com/teamrig/teamrig/commit/8ce98fd0a2e9cde08b9b0417f751e6e2d25f5fe6))
* **pipeline:** list the steps waiting on the tasks they follow (T3461) ([7882f32](https://github.com/teamrig/teamrig/commit/7882f320fa774cdf3652e491f1681ac3e76e3fd6))
* **queue:** a step waiting on the tasks it follows, outside the line (T3461) ([c9f0e7c](https://github.com/teamrig/teamrig/commit/c9f0e7c540f6270a4bb0761241da7c451a9409e0))
* **queue:** a step waits on the tasks it follows before it joins the line (T3461) ([7949a03](https://github.com/teamrig/teamrig/commit/7949a038732af68ce05d8e11e5245d1a30fea520))
* **queue:** readiness of the tasks a queued step must follow (T3461) ([6657c20](https://github.com/teamrig/teamrig/commit/6657c2052a33f3eaa7dd707b0eb33a6f77877010))
* **register:** a start names other open work in its files or areas (T3190) ([33da48b](https://github.com/teamrig/teamrig/commit/33da48b8f31bdeeb17990863313c53976a9debd7))
* **setup:** a setup backup names its AI CLI and takes every place from its paths ([a358520](https://github.com/teamrig/teamrig/commit/a3585200669f3bba3e559ed0bedb603ecd44a68a))
* **withdraw:** withdraw also takes out a step still waiting on the tasks it follows (T3461) ([7972325](https://github.com/teamrig/teamrig/commit/7972325a2155364f42273f29edf33ea54a57db30))


### Bug Fixes

* **budget:** the account's day holds no share for a team that moved to another machine (T6528) ([764c21b](https://github.com/teamrig/teamrig/commit/764c21b1cf6148df42b14a4aef589369d923a286))
* **config:** the migrate notice names an unstamped release as the next one ([#1768](https://github.com/teamrig/teamrig/issues/1768)) ([f7002c0](https://github.com/teamrig/teamrig/commit/f7002c02c2f966e4752b386f0f6464686045f7e3))
* **doctor:** flag a task id two registers of one tree hold, from teams that numbered apart before they joined (T7157) ([496e4a7](https://github.com/teamrig/teamrig/commit/496e4a7948d9f31cbc839da4c67538a7bcb7d7c4))
* **github:** read a stamped comment back without its made-with footer (T5081) ([47de907](https://github.com/teamrig/teamrig/commit/47de90782445ce84a38a7a673b7321c1f3416cc0))
* **issue:** public replies speak as the maintainers: a post naming a team session or its waits is refused (T6877) ([e236317](https://github.com/teamrig/teamrig/commit/e2363175e05fc59f43ae96ec1eeea5b9d223bb8d))
* **issue:** the post voice check reads the team's repositories from the checked repo, so no new line names the host (T6877) ([5096eb4](https://github.com/teamrig/teamrig/commit/5096eb46b96956a302e65d8f15cb8a15d809c062))
* **jira:** read a stamped comment back without its credit paragraph (T5081) ([25895ba](https://github.com/teamrig/teamrig/commit/25895ba88bee5858c6ccc6d0bc64984dd936b4be))
* **overview:** a call's task title prints JSON-quoted, so a quote in an imported title stays inside it (T6912) ([3d5382e](https://github.com/teamrig/teamrig/commit/3d5382ed3df9c542ab49e7589ced499d6e2a1b0e))
* **queue:** a queued push takes the whole host by default, as its pre-push gate is heavy (T7115) ([e06724b](https://github.com/teamrig/teamrig/commit/e06724be83a21fd871234e3a58e7dd38b3fba6ec))
* **release:** a tool sets release stamps to the shipping release ([#1768](https://github.com/teamrig/teamrig/issues/1768)) ([410d7b1](https://github.com/teamrig/teamrig/commit/410d7b1fa6ba2f2af799f4ce5873d1087c66154c))
* **sessions:** the idle pass opens a tab teamrig did not close for exempted work it can start (T7188) ([473a02f](https://github.com/teamrig/teamrig/commit/473a02f87b3a645ed1e2edd30fbb6277a5fc2064))
* **ship:** a task whose ref is a pull request opens titled by its first commit, closing nothing (T7062) ([5b4a01e](https://github.com/teamrig/teamrig/commit/5b4a01e7539c1695d25f8ae03ce63c9530a53a79))


### Performance Improvements

* **overlap:** a start or check reads only the worktree heads that moved, and git status only for the starting task (T3190) ([32b68dc](https://github.com/teamrig/teamrig/commit/32b68dcadc55480f547ac85c4bc2a2f8537efa9b))

## [0.570.0](https://github.com/teamrig/teamrig/compare/teamrig-v0.569.0...teamrig-v0.570.0) (2026-12-15)


### Features

* **budget:** count the asks from the registers below a team and its pending exec reviews as awaited answers (T3143) ([c4cdb75](https://github.com/teamrig/teamrig/commit/c4cdb7543106914ca437613ddfc103a4c2ce859d))
* **budget:** every budget reading counts the asks across the team tree (T3143) ([8ef3b77](https://github.com/teamrig/teamrig/commit/8ef3b770e2eb8b41c6067416d64afe9131fbea41))
* **config:** register.raiseWaitedOn, on by default, raises a task another session waits on to the waiter's priority (T6896) ([e28a09d](https://github.com/teamrig/teamrig/commit/e28a09daab65be1a6bd403ab27dcb63dc7d33173))
* **core:** open a URL in the person's browser with the system's own opener, no shell (T7171) ([b03ebd2](https://github.com/teamrig/teamrig/commit/b03ebd2edfcc61e23dd357a07020a37b81905349))
* **exec:** name the requests and runtime pins waiting on the security reviewer (T3143) ([c096c6b](https://github.com/teamrig/teamrig/commit/c096c6b1f3f8bda8cb9099928456317ca5060711))
* **guards:** the serve record is a secret file, where TEAMRIG_HOME moves the kit home too (T7171) ([8985a70](https://github.com/teamrig/teamrig/commit/8985a703de64525c9c0cf6874da8e8f6ba9aee79))
* **meeting:** hook meeting-due answers the clash of a meeting at its slot for the tab band (T6141) ([4577af2](https://github.com/teamrig/teamrig/commit/4577af2971763055bb5921633ab85a8a56af5504))
* **mod:** a band above the prompt names a meeting due while another is on, with Remind and the switch (T6141) ([0c35d4b](https://github.com/teamrig/teamrig/commit/0c35d4b697dd5681eb93a11b61decdf59d5cb363))
* **mod:** the meeting hand keeps the clash the CLI names and runs a band press as the person's line (T6141) ([6d69e10](https://github.com/teamrig/teamrig/commit/6d69e108fdac650713eabd6d5bd9e91675e88e9c))
* **register:** a task a p1 waits on rises to p1 in the waiting write, so a review that holds a merge wakes its reviewer (T6896) ([90ac10c](https://github.com/teamrig/teamrig/commit/90ac10ccd3c21ffefa826a910aa7231ad3274270))
* **register:** budget-exempt work skips the class share hold too, and follows an exempted task's tracker ref and needs (T7170) ([142fc53](https://github.com/teamrig/teamrig/commit/142fc53ed798779562ca4e7d247de82f302b86ce))
* **serve:** a followed query is checked as events checks its flags and looked at by events' own looks, in the kit reach (T7171) ([837846f](https://github.com/teamrig/teamrig/commit/837846fd2892308270ec3b886d8e39dd8b78c372))
* **serve:** GET /api/events streams events' frames, one watcher per followed query while a page follows it (T7171) ([5e91ce6](https://github.com/teamrig/teamrig/commit/5e91ce6a2f93ce138db18b756ecc0c175a27965b))
* **serve:** GET /api/read answers what teamrig read --json answers, its query held to read's own checks (T7171) ([7d95a5f](https://github.com/teamrig/teamrig/commit/7d95a5f6a2b527f56fb13946f6d9b96e1a029ea6))
* **serve:** teamrig serve starts the local service, or reuses a recorded one that proves its token (T7171) ([d40dd3c](https://github.com/teamrig/teamrig/commit/d40dd3c43d1bfe92ac6f44ec3d7a92b901ed4217))
* **serve:** the local listener port on 127.0.0.1, the proof and open routes and the security headers (T7171) ([5e5a6d9](https://github.com/teamrig/teamrig/commit/5e5a6d99a0b091fe682aacc3ac083e08e9372e4f))
* **serve:** the pages come from the app's own folder alone, plain paths and a fixed type map, past every route (T7171) ([15ec54f](https://github.com/teamrig/teamrig/commit/15ec54f3ecff946ec96461d3851f7a1019a97660))
* **serve:** the request gate, with one-time open codes and minted browser cookies (T7171) ([f2ac057](https://github.com/teamrig/teamrig/commit/f2ac0577a70c61b160b2ff470f0fa5dcebbff9a1))
* **serve:** the serve ports on the runtime: socket, user-only record, proof and open-code asks, browser (T7171) ([527a400](https://github.com/teamrig/teamrig/commit/527a4008092348c5ab54048d4af87b0417e470ab))
* **serve:** the serve record, written user-only in one step and reused only after the service proves it holds the token (T7171) ([c085434](https://github.com/teamrig/teamrig/commit/c085434e65c72c0cf26ed1e8ccbd203f0b4f6180))
* **serve:** the service can end a stream itself, as when what feeds it fails (T7171) ([d9ca528](https://github.com/teamrig/teamrig/commit/d9ca528d0fd1af990c835d53910a409d947d44cf))
* **serve:** the service keeps 256 built answers by revision, least recently used first out (T7171) ([3c81afb](https://github.com/teamrig/teamrig/commit/3c81afbe24a549ea737b7ba1264421ac48337ea9))
* **set:** the owner of a task raised by a wait hears it in its inbox (T6896) ([20d302b](https://github.com/teamrig/teamrig/commit/20d302b9e05158376926b85f05de16392fe32a89)), closes [#3309](https://github.com/teamrig/teamrig/issues/3309)
* **slash:** a press in the band above the prompt runs as the person's own line (T6141) ([67ee6f4](https://github.com/teamrig/teamrig/commit/67ee6f4ab168f29a150ffb95e797d28f1e0f3570))
* **sync:** an outside person's pull request is imported exempted from budget holds (T7170) ([4fbd3a4](https://github.com/teamrig/teamrig/commit/4fbd3a4d6a40ba11f827cae5583113f17d9bd1d1))


### Bug Fixes

* **budget:** an exec request whose window closed is no longer an awaited answer (T3143) ([f2c9924](https://github.com/teamrig/teamrig/commit/f2c9924f9444efd9f58ff2b19572dc9c94661c97))
* **ci:** every-check waits out a jobs API lag of minutes, not 60 s (T6883) ([3066a61](https://github.com/teamrig/teamrig/commit/3066a61cc3423dc2abab96b6f7fe4f346fe08e12))
* **register:** only a review or approval ask rises to p1; other waited-on tasks rise to the waiter's priority (T6896) ([fae1811](https://github.com/teamrig/teamrig/commit/fae1811fb4d8b5c8c473a721cf63d5fdd4a6ccae))
* **release:** npm-publish waits 6 minutes for the registry and says a publish npm accepted is unconfirmed, not unpublished (T7152) ([1ab40ba](https://github.com/teamrig/teamrig/commit/1ab40ba1224ca5d724851e00febca0cbc88e405f))
* **sessions:** a resume that ran no turn before its close reopens fresh (T6974) ([688b077](https://github.com/teamrig/teamrig/commit/688b0775fc9cf835429712c4f0f677d6f55646d7))

## [0.569.0](https://github.com/teamrig/teamrig/compare/teamrig-v0.568.0...teamrig-v0.569.0) (2026-12-14)


### Features

* **release:** promote and main-as-is refuse a run by hand the workflow token started (T7142) ([46c4f06](https://github.com/teamrig/teamrig/commit/46c4f06db9663608702a38ec0138a4f8995f5be0))


### Bug Fixes

* **release:** npm-watch verifies npm's provenance by its sha512 digest (T7149) ([0a6b66e](https://github.com/teamrig/teamrig/commit/0a6b66e69c84b103783785ea8b241107ac8b7822))
* **ship:** a merge re-run resumes from the pushed head a killed merge replayed (T7044) ([e539a9b](https://github.com/teamrig/teamrig/commit/e539a9b0759a908376d2e5ff2ec56547c3cdc200))

## [0.568.0](https://github.com/teamrig/teamrig/compare/teamrig-v0.567.0...teamrig-v0.568.0) (2026-12-14)


### Features

* **merge:** refuse a merge whose rebased lock names a package the linked install lacks (T7046) ([fe9590c](https://github.com/teamrig/teamrig/commit/fe9590c3d5b17abed2c9acb9905d01d619a2782f))
* **queue:** refuse a build, test, lint or push step whose install lacks a locked package (T7046) ([8cb4653](https://github.com/teamrig/teamrig/commit/8cb4653a3f62be7f955199cb67e998ff3d46475d))
* **worktree:** check a folder's package-lock.json against the install its node_modules links to (T7046) ([4f47bae](https://github.com/teamrig/teamrig/commit/4f47bae9751571060dab3b01d32a0e2b26b1024b))


### Bug Fixes

* **ci:** the fresh-install check can wait for the processes its run leaves under the scratch home (T7129) ([f6800a3](https://github.com/teamrig/teamrig/commit/f6800a36f59dacffa4d227e5cb54123990ed0c85))
* **ci:** the fresh-install check waits for the hidden kit copy before it removes the scratch home (T7129) ([9e22980](https://github.com/teamrig/teamrig/commit/9e22980b79696d45ef59d697c0ee68308cc5137c))
* **cli:** a hook binds a tab bound in one team in no other team (T3127) ([ac20986](https://github.com/teamrig/teamrig/commit/ac20986b9dd59fa60e3545cc15f8f5cb059d60d1))
* **cli:** a tab bound in one team binds in no other team from a tool call (T3127) ([665de2d](https://github.com/teamrig/teamrig/commit/665de2d79716281e0ab8e8d4d97c9683188cab3a))
* **cli:** a tab bound to a session in one team writes in no other team of the kit home (T3127) ([ca7f54c](https://github.com/teamrig/teamrig/commit/ca7f54c924b4a88df6f2278fe2d75f3d8097414f))
* **config:** config set reads an anyOf of choices, so the lead sets refresh.autoRestart (T7077) ([4250707](https://github.com/teamrig/teamrig/commit/42507078a8ffc71bafff31b8201d8339b762e172)), closes [#3426](https://github.com/teamrig/teamrig/issues/3426)
* **db-write-guard:** a team's SQL program gets every dialect's reading ([#2536](https://github.com/teamrig/teamrig/issues/2536)) ([6194abf](https://github.com/teamrig/teamrig/commit/6194abff4b7eac186e373f72600f8618ff81fcd7))
* **db-write-guard:** a team's SQL program skips no comment ([#2536](https://github.com/teamrig/teamrig/issues/2536)) ([7e5e128](https://github.com/teamrig/teamrig/commit/7e5e128c4e6e0db8684b93dc41ad51c07e5d8581))
* **db-write-guard:** a write word in a SQL comment or a psql echo line is no write ([#2536](https://github.com/teamrig/teamrig/issues/2536)) ([10c6bdb](https://github.com/teamrig/teamrig/commit/10c6bdbbba579fc4162a5573d988c26d52159a82))
* **db-write-guard:** count psql print text and an echoing run's comments ([#2536](https://github.com/teamrig/teamrig/issues/2536)) ([638bb42](https://github.com/teamrig/teamrig/commit/638bb426e11d76e74529aebc51f591e80cb14bcf))
* **db-write-guard:** match whole a file the line may change before a client reads it ([#2536](https://github.com/teamrig/teamrig/issues/2536)) ([ef2422f](https://github.com/teamrig/teamrig/commit/ef2422fc09ea5e02c73b827311c2863594550b67))
* **db-write-guard:** match whole a psql or mysql text with a non-ASCII character right before a backslash, or a mysql backtick ([#2536](https://github.com/teamrig/teamrig/issues/2536)) ([d0bcee7](https://github.com/teamrig/teamrig/commit/d0bcee75417e3c0dab97b89dce7fb9dc311747f9))
* **db-write-guard:** read a SQL text as its client reads it before skipping a comment ([#2536](https://github.com/teamrig/teamrig/issues/2536)) ([96db5c4](https://github.com/teamrig/teamrig/commit/96db5c4921d60236d79c4e622c4e7dbf475ed64c))
* **db-write-guard:** skip a SQL comment only where the guard sees all a client run reads ([#2536](https://github.com/teamrig/teamrig/issues/2536)) ([8b36702](https://github.com/teamrig/teamrig/commit/8b36702707609a621408c25c88447a96ee0e3d8d))
* **register:** an approved task keeps its approval beside another person's wait, so the idle pass stops offering it (T7126) ([c23ba8a](https://github.com/teamrig/teamrig/commit/c23ba8a24dd5b3b894d69b29cfd566e1783565b3))

## [0.567.0](https://github.com/teamrig/teamrig/compare/teamrig-v0.566.0...teamrig-v0.567.0) (2026-12-14)


### Features

* **cases:** a bug, incident, reopened or owner-decided task set done gets a draft case record ([#2931](https://github.com/teamrig/teamrig/issues/2931)) ([5edee67](https://github.com/teamrig/teamrig/commit/5edee67736b2365edca2fcca728165205c072da0))
* **cases:** check flags CASE-UNCONFIRMED on a draft case record left unconfirmed ([#2931](https://github.com/teamrig/teamrig/issues/2931)) ([0468afa](https://github.com/teamrig/teamrig/commit/0468afaff999659119b1e81655f259057fda22c6))
* **cases:** the owning session confirms a draft case record in one step with case confirm ([#2931](https://github.com/teamrig/teamrig/issues/2931)) ([343e02f](https://github.com/teamrig/teamrig/commit/343e02fbd2db26628acc9a6fcd331abc29ae19ce))
* **interface:** decisions serves the leaders' budget cuts, stops and lifts as holds, read from the budget's logs (T5682) ([39fe4ab](https://github.com/teamrig/teamrig/commit/39fe4abd821f3f8d7d66bcd6ea8f745b310af25c))
* **overview:** the leaders' budget holds close the leaders' calls, in overview and the meeting agenda (T5682) ([c509276](https://github.com/teamrig/teamrig/commit/c5092769a23b8e75300308311777d95fc3d90664))


### Bug Fixes

* **cases:** the lead confirms an owner-decided record whose task is gone ([#2931](https://github.com/teamrig/teamrig/issues/2931)) ([511a2ed](https://github.com/teamrig/teamrig/commit/511a2edd0efbd554e487b6894e796e685ab7f837))
* **check:** an unreadable cases folder warns instead of failing check ([#2931](https://github.com/teamrig/teamrig/issues/2931)) ([445c11a](https://github.com/teamrig/teamrig/commit/445c11a5dc92c1a086c90777aa64f81ae861b1e7))
* **testing:** a spec's process writes its pid line whole, by rename (T7084) ([51ab419](https://github.com/teamrig/teamrig/commit/51ab41995ab4d4a017b88ab230f535abcefdc7d0))
* **worktree:** the could-not-tell note says the next worktree add asks again ([#3139](https://github.com/teamrig/teamrig/issues/3139)) ([60deab4](https://github.com/teamrig/teamrig/commit/60deab4ebba3833a8b5e47cc5b9a7eff3670cdd0))
* **worktree:** the skip notes claim nothing about an earlier wiring ([#3139](https://github.com/teamrig/teamrig/issues/3139)) ([c4d5364](https://github.com/teamrig/teamrig/commit/c4d536406eb1231042f600107d2941adec2c93f3))

## [0.566.0](https://github.com/teamrig/teamrig/compare/teamrig-v0.565.0...teamrig-v0.566.0) (2026-12-14)


### Features

* **composition:** load only the running host with its name (T6808) ([b5695c8](https://github.com/teamrig/teamrig/commit/b5695c8ccce2d58d03eef553a945cda03de05bc8))
* **release:** a publish tool for the npm package teamrig, from stable's attested install script (T6211) ([3e24978](https://github.com/teamrig/teamrig/commit/3e2497863782fe6a6de9e14ac61ef2fcf462e8f5))
* **release:** npm-publish CLI runs the publish from a scratch folder outside both checkouts (T6211) ([c643c15](https://github.com/teamrig/teamrig/commit/c643c15aa9b1ffe72032518b4d7cb6e7e44e9ef8))
* **release:** npm-watch checks each listed teamrig version is one our publish job made (T6803) ([cfdc6ed](https://github.com/teamrig/teamrig/commit/cfdc6ed5d15d465e9b35220a4f83b033fb7e5199))
* **release:** npm-watch CLI runs the watch from a fresh scratch folder and exits 1 on any finding (T6803) ([fbdb800](https://github.com/teamrig/teamrig/commit/fbdb800babbe6a54e85437ec8ccefb389c02a13f))
* **release:** npm-watch finds a recently unpublished version and a maintainer the reviewed list does not name (T6803) ([2e67512](https://github.com/teamrig/teamrig/commit/2e675123db92bbf61c1a3f43ef2b927a18f2bc96))
* **statusline:** a lean entry shows the line from the kept context, or says the full command must (T6808) ([2cf7c9c](https://github.com/teamrig/teamrig/commit/2cf7c9cbad4a655126c198294c7d27e3134c7ed4))


### Bug Fixes

* **release:** the npm jobs keep gh's release attestation check in tools, as kit update checks in process now (T6803) ([cec4165](https://github.com/teamrig/teamrig/commit/cec41651b6dfc7af18e81645e32658cfac6541ae))
* **release:** the npm watch reads the registry through the core https client (T6803) ([28a0628](https://github.com/teamrig/teamrig/commit/28a0628143506a829fdd864406efee68ea10f7b0))
* **statusline:** the HEAD read checks the opened file, not its path, and never waits on a pipe (T6808) ([9761854](https://github.com/teamrig/teamrig/commit/9761854a95bd73f193ce7d7808cd20c4be0ffa80))


### Performance Improvements

* **statusline:** read the branch from the HEAD file, starting no git process (T6808) ([5096f6d](https://github.com/teamrig/teamrig/commit/5096f6dca9cde933d22dd92f8503b9e5fdadae62))
* **statusline:** refreshes run the lean entry through the kit launcher, the full command only when it cannot answer (T6808) ([386f7a2](https://github.com/teamrig/teamrig/commit/386f7a2f10de0f470747a67e3cf30f145e05b9b7))
* **statusline:** the full status line keeps what it read from the team, stamped by its files (T6808) ([e0ad4ea](https://github.com/teamrig/teamrig/commit/e0ad4ea7ac2bf1dee98ea14e0ad3e89c8641baa2))

## [0.565.0](https://github.com/teamrig/teamrig/compare/teamrig-v0.564.0...teamrig-v0.565.0) (2026-12-14)


### Features

* **cli:** check flags STACK-CHECK-DUE under DUTIES on the stack check's holder (T7116) ([cc5ab68](https://github.com/teamrig/teamrig/commit/cc5ab6852870e683548988a07185fbac4476b6ac))
* **cli:** teamrig stack-check prints the stack check's holder, last run and next due day, and --done records a run (T7116) ([d3fbec5](https://github.com/teamrig/teamrig/commit/d3fbec5228122451edfe7ab95941fa84930c351b))
* **config:** stackCheck.everyDays sets the security reviewer's stack-check interval (T7116) ([d682b22](https://github.com/teamrig/teamrig/commit/d682b221621c2bd38cb25ca980579a9d709c62ab))
* **meeting:** the agenda says the meeting ends by itself once every card has its answer (T6995) ([fb4f39a](https://github.com/teamrig/teamrig/commit/fb4f39a4dfb90240833a57a45e8196ead0b05131))
* **meeting:** the daily meeting ends by itself once every card is answered (T6995) ([cdf7691](https://github.com/teamrig/teamrig/commit/cdf76914106557480c0585169a4caafc1c509fea))
* **security:** the stack-check run log and its due day (T7116) ([ec83ccf](https://github.com/teamrig/teamrig/commit/ec83ccfa5b985221d3bd4250632162cd6c2bb894))
* **security:** the STACK-CHECK-DUE duty flag and who holds the stack check (T7116) ([b812b7f](https://github.com/teamrig/teamrig/commit/b812b7f4e032fd7b98a8de8773d69dd012ddd2b8))


### Bug Fixes

* **kit:** a person's kit use, install and update log to the restore log (T7060) ([d56d71b](https://github.com/teamrig/teamrig/commit/d56d71bf4374c6bade05ef3095b4fb3ce19a2008))
* **kit:** a session start copies the plugin in a hidden kit self-install, logging each copy (T7060) ([caa98f9](https://github.com/teamrig/teamrig/commit/caa98f9609feac4d140e77e6bacee291c3d0c916))
* **kit:** the plugin's kit source kind is named once, in the kit records (T7060) ([925f496](https://github.com/teamrig/teamrig/commit/925f49639b38d55322795ab6aeec000d6b63c604))

## [0.564.0](https://github.com/teamrig/teamrig/compare/teamrig-v0.563.2...teamrig-v0.564.0) (2026-12-13)


### Features

* **branch:** branch prune prunes the branches on origin too, by the same rule plus a merged or closed pull request (T6932) ([db6a406](https://github.com/teamrig/teamrig/commit/db6a4066c717b1d2a298abbee902dc1845036dcc))
* **check:** BRANCH-LEFTOVER flags a repository past register.check.leftoverBranches landed branches (T6932) ([dc694e4](https://github.com/teamrig/teamrig/commit/dc694e4aa2242ddc81d552ec8315df4fd35b6a30))
* **connector:** codehost.branch-pulls reads the pull requests each branch heads (T6932) ([0f30b65](https://github.com/teamrig/teamrig/commit/0f30b65f87505c234bc88936459d8c59266a5618))


### Bug Fixes

* **ci:** the invisible-character check reads no symbolic link, and only the file it checked (T7068) ([a5f19ae](https://github.com/teamrig/teamrig/commit/a5f19ae741924c4591e4dca34f365da3304d9683)), closes [#3410](https://github.com/teamrig/teamrig/issues/3410)
* **kit:** kit use writes the kit launcher of the version it moves to (T7072) ([e123721](https://github.com/teamrig/teamrig/commit/e123721af3d53c7a1e591d3304e4aa278ae8d2bd))
* **queue:** a merge, ship or deploy step takes the whole host, as teamrig merge does (T7013) ([40096ab](https://github.com/teamrig/teamrig/commit/40096abc12efd7015e0a1986069240d3a0327cfa))

## [0.563.2](https://github.com/teamrig/teamrig/compare/teamrig-v0.563.1...teamrig-v0.563.2) (2026-12-13)


### Bug Fixes

* **ci:** a push to a contributor's fork takes the forked repo's pre-push scope (T6977) ([2e51f5e](https://github.com/teamrig/teamrig/commit/2e51f5e55fbf799de41a2c38a88495bb1aa1d0f8))
* **release:** hold v0.562.0 and v0.563.0 from the stable promote, as their kit launcher refuses every call (T7065) ([fbdf0aa](https://github.com/teamrig/teamrig/commit/fbdf0aa99fc2dcbf0fb78a492f1bf4de2deab05f))
* **team-move:** team import writes each mapped project's .teamrig.json marker (T6842) ([32bfa35](https://github.com/teamrig/teamrig/commit/32bfa3500907dd594b00c8af2c8673a23ad5d1c6))

## [0.563.1](https://github.com/teamrig/teamrig/compare/teamrig-v0.563.0...teamrig-v0.563.1) (2026-12-13)


### Bug Fixes

* **kit:** a broken current still runs kit use of an intact kept version, the way out its refusal names (T7063) ([adc4f9b](https://github.com/teamrig/teamrig/commit/adc4f9b7b529c812380f6383440d3829c10e17d4))
* **kit:** the launcher runs a version whose runtime dependencies sit in dist/node_modules, each file listed (T7063) ([0373373](https://github.com/teamrig/teamrig/commit/0373373cce2fc8423e2424175b61a59caf70bf18))
* **ship:** refresh index stat cache before git stash create in holdHead ([5fdf5a3](https://github.com/teamrig/teamrig/commit/5fdf5a3baf8ba9e9c8a4e3918bdf179560208066))

## [0.563.0](https://github.com/teamrig/teamrig/compare/teamrig-v0.562.0...teamrig-v0.563.0) (2026-12-13)


### Features

* **cli:** a run in the person's own terminal can ask them a yes (T7017) ([d9c371c](https://github.com/teamrig/teamrig/commit/d9c371ce9163a3c5d959724ab6f4512b1ad92014))
* **cli:** teamrig install sets the kit and every AI CLI up in one run (T7017) ([0fda81e](https://github.com/teamrig/teamrig/commit/0fda81e4780fbb7663b0de2989373263cc79cf14))
* **install:** npx teamrig install previews with no clone and sets the hosts up through the kit's own install (T7017) ([124ca31](https://github.com/teamrig/teamrig/commit/124ca31dbe11f61d5d9ad4f8a9acd92cc470b277))
* **setup:** setup hosts writes the own files of a host with no session launcher (T7017) ([670f3e2](https://github.com/teamrig/teamrig/commit/670f3e2530a70196df5272fef7ee177c8a728641))


### Bug Fixes

* **install:** install reads its own --host, not the host the run goes under (T7017) ([8ad0f10](https://github.com/teamrig/teamrig/commit/8ad0f10adbd4bcfc5c3487779653ae2aa9b25f7f))

## [0.562.0](https://github.com/teamrig/teamrig/compare/teamrig-v0.561.0...teamrig-v0.562.0) (2026-12-13)


### Features

* **automode:** read the rules that stop teamrig from every rules file a session loads (T6903) ([e13561d](https://github.com/teamrig/teamrig/commit/e13561d64c1275acced3510ea01bffcbf4dc8554))
* **codex-cli:** name the forbidden and prompt rules on teamrig in any rules file (T6903) ([010dcbb](https://github.com/teamrig/teamrig/commit/010dcbba86b139089975e3d3d93b07c9b89a34ae))
* **config:** delivery.queue.allCoreKinds names the step kinds whose runner takes every core (T6513) ([64be1c3](https://github.com/teamrig/teamrig/commit/64be1c39ffa954aee4c319e59adf6cc96a9a0115))
* **kit:** kit update checks the release attestation in teamrig, no gh needed (T6917) ([93db4c3](https://github.com/teamrig/teamrig/commit/93db4c3a9eb9c50e364c2d8aa001aec06f94498a))
* **kit:** verify a release list's Sigstore bundle in teamrig against a pinned trusted root (T6917) ([bb8db68](https://github.com/teamrig/teamrig/commit/bb8db68e4467e30e147c7b143a057e6a9b5cb2c3))
* **meeting:** the daily agenda lists the leaders' calls since the meeting before, those on what the owner set first ([#3250](https://github.com/teamrig/teamrig/issues/3250)) ([89d9bb3](https://github.com/teamrig/teamrig/commit/89d9bb32e94e2b249b1b2a33734aa9276e39188d))
* **queue:** a step of delivery.queue.allCoreKinds never shares the host with another such step (T6513) ([789f811](https://github.com/teamrig/teamrig/commit/789f811bce5875e4b8f598d5188f6f463ad6aeff))
* **update:** a leader's change with no note to a task the owner asked for warns that the owner reads it with no why ([#3250](https://github.com/teamrig/teamrig/issues/3250)) ([86d5746](https://github.com/teamrig/teamrig/commit/86d57465494528d142e9331cca95412bffb91d95))
* **wake:** a pile of unseen work below wake.priority wakes a session once (T6895) ([35a1645](https://github.com/teamrig/teamrig/commit/35a1645e3a6cb035e27d7b1bb0d969a155c1b5f6))


### Bug Fixes

* **antigravity-cli:** deny reads of the ecdsa and dsa ssh keys in the home folder ([2f50264](https://github.com/teamrig/teamrig/commit/2f502645c9ace9ae435e974c5f5f2bf152c4dadb))
* **antigravity-cli:** MCP result hooks match call_mcp_tool, the one tool agy 1.5.22 runs every MCP call through ([dc5ad77](https://github.com/teamrig/teamrig/commit/dc5ad77f210eacc2e7fbc06775ee21a09869cda9)), closes [#3363](https://github.com/teamrig/teamrig/issues/3363)
* **antigravity-cli:** word the output-redact row in plain ASCII ([2d3b170](https://github.com/teamrig/teamrig/commit/2d3b170ede0ad874e69a40f2912b70b4201c46f6))
* **doctor:** the task-ui check passes on the docked pane, under its name before or after the rename ([a4f7365](https://github.com/teamrig/teamrig/commit/a4f7365cc25b6afd439233c9629ac64db4251748))
* **idle-pass:** a HOOKLESS line says what kept it and names both routes when no process proves its tab runs (T6979) ([3b8a31e](https://github.com/teamrig/teamrig/commit/3b8a31ea15aae1a28bb6d7a14a30986e419c7781))
* **inbox:** a wake to a session with no running tab that teamrig did not close says AWAY, never WAKES (T6979) ([de3ab7f](https://github.com/teamrig/teamrig/commit/de3ab7fbbecc99391dde7de1da54abb5d173982f))
* **settings-writers:** setup hosts --yes is the person's alone, as setup hooks is (T6961) ([75e7e0b](https://github.com/teamrig/teamrig/commit/75e7e0b7acbe3133d9ea44a05401468e706fee92))
* **update:** the update notice tracks the pane under its new name, teamrig-ui ([4fe5f16](https://github.com/teamrig/teamrig/commit/4fe5f16d974ece5612f9ce9a8f66ba3f9a773352))

## [0.561.0](https://github.com/teamrig/teamrig/compare/teamrig-v0.560.0...teamrig-v0.561.0) (2026-12-12)


### Features

* **config:** refresh.sessionContextTokens, a refresh limit per session ([#1543](https://github.com/teamrig/teamrig/issues/1543)) ([74b438c](https://github.com/teamrig/teamrig/commit/74b438c24c166eefe63abcac8edd3e79094237b5))
* **mod:** the refresh hand sends the context window again, and refresh-mid keeps it ([#1543](https://github.com/teamrig/teamrig/issues/1543)) ([aa8cc5b](https://github.com/teamrig/teamrig/commit/aa8cc5b0f01ac406d339f9871b788e0650b1886f))
* **refresh:** cap a session's own limit at 80% of its reported context window, and say so once per window ([#1543](https://github.com/teamrig/teamrig/issues/1543)) ([c0ecee1](https://github.com/teamrig/teamrig/commit/c0ecee10c45f94e488d33b81d0cd663c0f698ce8))
* **refresh:** the state file keeps the context window the mod last reported ([#1543](https://github.com/teamrig/teamrig/issues/1543)) ([b1e3d5f](https://github.com/teamrig/teamrig/commit/b1e3d5fd33c01c2cdf4797568b1da18c3d58347f))
* **register:** an import's new task can carry a note, written as an update after its create (T6771) ([af79ce4](https://github.com/teamrig/teamrig/commit/af79ce4c2bee5e797279061db628a1c2bf8f9009))


### Bug Fixes

* **refresh:** a kept context window holds in the tab that reported it, and is unreported in another ([#1543](https://github.com/teamrig/teamrig/issues/1543)) ([3c41871](https://github.com/teamrig/teamrig/commit/3c41871a497348810d90a963f657e860e85318e9))
* **refresh:** a window is left unrecorded in a newer teamrig's state file, and the decision goes on ([#1543](https://github.com/teamrig/teamrig/issues/1543)) ([07d8b8c](https://github.com/teamrig/teamrig/commit/07d8b8c08f127bd9b161151d004e4e20acfbdec3))
* **sync:** an archived task holds its issue only until the issue changes after it; then the sync adds a task naming it (T6771) ([b1f98ef](https://github.com/teamrig/teamrig/commit/b1f98efc3ca3aa579e8dfc99afeed5ebb24d6306))
* **sync:** hold the issues of tasks a rotation archived, adding no second task (T6771) ([fb0f129](https://github.com/teamrig/teamrig/commit/fb0f1294e759e80a5824985a3246d83cf600ce6d))

## [0.560.0](https://github.com/teamrig/teamrig/compare/teamrig-v0.559.0...teamrig-v0.560.0) (2026-12-12)


### Features

* **plugin-api:** a host declares which modes a resumed session runs in (T6500) ([6e133c2](https://github.com/teamrig/teamrig/commit/6e133c2ef7c0c92cde56b54d9db3a53b88c50ba7))


### Bug Fixes

* **budget:** a guessed start past its latest reading is kept, so a reset in that read is seen ([#3328](https://github.com/teamrig/teamrig/issues/3328)) ([4f31099](https://github.com/teamrig/teamrig/commit/4f31099348cba0502a43f67c3ee951ab36d3694f))
* **printable:** refusal checks pass a lone ZWNJ or ZWJ that joins letters or emoji (T6968) ([2966ce7](https://github.com/teamrig/teamrig/commit/2966ce77a10294b4648ef7ff1dfa7678aa424312))
* **push-guard:** doubt words the shell's readings split only where the split command runs git (T6857) ([0dc5406](https://github.com/teamrig/teamrig/commit/0dc5406b41b0232b2f4379bf178fe2aeb434e3dc))
* **restore:** a first event that is no start records no modes on a host whose resumes keep them (T6500) ([5bf403b](https://github.com/teamrig/teamrig/commit/5bf403b7e66d933d2ab879c940d7692f075fc881))
* **restore:** a restore entry keeps the modes its host session began with (T6500) ([418fbc5](https://github.com/teamrig/teamrig/commit/418fbc52ef01b6e51def2518609aa3dca880c27f))
* **restore:** a restore entry takes a resume's modes by the host's modesOnResume (T6500) ([b52f70c](https://github.com/teamrig/teamrig/commit/b52f70ce949430af0aaf59024ae49b6c432e6fc3))
* **secret-guard:** a refused Grep glob says it overrides ripgrep's skips, and how to narrow it (T2799) ([1004703](https://github.com/teamrig/teamrig/commit/100470310d8202418242a67f91c11a626d68c559))
* **sessions:** a resumed session's record keeps the modes its host session began with (T6500) ([1522b5f](https://github.com/teamrig/teamrig/commit/1522b5fd1cc7589fcf0845a9bfabc3c664f798ae))
* **sessions:** a session record names a resumed tab's modes by the host's modesOnResume (T6500) ([1a3bc7a](https://github.com/teamrig/teamrig/commit/1a3bc7af8c8e66d1bf996f7f554f30dc87e717ee))

## [0.559.0](https://github.com/teamrig/teamrig/compare/teamrig-v0.558.0...teamrig-v0.559.0) (2026-12-12)


### Features

* **budget:** name why a turn's use happened (T4411) ([26c1799](https://github.com/teamrig/teamrig/commit/26c17990a2b4772cb7ebb68d0198d22177b8f60d))
* **budget:** rollup format 2 keeps each use row's reason (T4411) ([e956e70](https://github.com/teamrig/teamrig/commit/e956e70c93fe5a173fb086ddb25163f0e50b67ad))
* **package-guard:** a parsed run keeps the innermost teamrig runner's own words (T4411) ([05e94a9](https://github.com/teamrig/teamrig/commit/05e94a986af477caf41a1cac8e70f159302c7843))


### Bug Fixes

* **budget:** a queued step run again reads as a rerun, a status read keeps a wake (T4411) ([0e02fa4](https://github.com/teamrig/teamrig/commit/0e02fa4def2e9654b09e4d15f64c362c11b31a85))
* **budget:** an outside review is read from the plugin's intake skill alone, never a repository's own skill (T4411) ([3c5d811](https://github.com/teamrig/teamrig/commit/3c5d811096fa796815a7936366465f8096572287))
* **budget:** the reason names sit apart from their reader, so the read entry reaches no node: module (T4411) ([4eab48b](https://github.com/teamrig/teamrig/commit/4eab48b6f1ec130fff48f32e4821cf22febb4058))
* **idle:** a tab reopened moments ago is not closed as quiet from before its close (T6922) ([0526365](https://github.com/teamrig/teamrig/commit/0526365f253fa41faa64e6dfa081048e3c10d6b6))
* **permissions:** the GitHub role's issue close takes --reason and --duplicate-of (T6950) ([4b40bcb](https://github.com/teamrig/teamrig/commit/4b40bcb4c66426044fe0c6343ab5fe31433ca5d7))

## [0.558.0](https://github.com/teamrig/teamrig/compare/teamrig-v0.557.1...teamrig-v0.558.0) (2026-12-12)


### Features

* **permissions:** Antigravity CLI lists the rules that block teamrig's commands (T6904) ([147ba26](https://github.com/teamrig/teamrig/commit/147ba2623645b67e5384f275435f88922f0120f5))
* **team-move:** team export --reviewed carries a file read and found holding no secret, pinned to its sha256 (T6652) ([8d45b9d](https://github.com/teamrig/teamrig/commit/8d45b9d4acb7635d3ca604f4387ae6238fc91306))


### Bug Fixes

* **ci:** the coverage gate names the failing tests in its finding (T6849) ([727c40a](https://github.com/teamrig/teamrig/commit/727c40a5ca78e295a097ea6699e0ea10e7d6b844))
* **core:** printable escapes every invisible format character ([95499aa](https://github.com/teamrig/teamrig/commit/95499aaf170dd613cc34f71e6aa0d8c3a5c9f9b6))

## [0.557.1](https://github.com/teamrig/teamrig/compare/teamrig-v0.557.0...teamrig-v0.557.1) (2026-12-12)


### Bug Fixes

* **queue:** every team on its tree root's host lock orders the line by the root's admission rules (T3046) ([36d415e](https://github.com/teamrig/teamrig/commit/36d415ef2be9ce1beaba144cc303a960d4b0d24e))

## [0.557.0](https://github.com/teamrig/teamrig/compare/teamrig-v0.556.0...teamrig-v0.557.0) (2026-12-12)


### Features

* **antigravity:** pass userHome to denyLines for absolute home credential rules ([987ddf9](https://github.com/teamrig/teamrig/commit/987ddf945929e6889c2624fbec481787453b504d))
* **automode:** flag a missing, wiped or blocked auto mode install (T6902) ([4bda378](https://github.com/teamrig/teamrig/commit/4bda3786e61629fa2f9381c75ee8d37d70d9fc47)), closes [#3330](https://github.com/teamrig/teamrig/issues/3330)
* **permissions:** a host reports the rules that block teamrig's commands (T6902) ([5caa90f](https://github.com/teamrig/teamrig/commit/5caa90fed77a5e56d9b8991c67542faed79668ac))
* **restore:** a tab stopped on the usage limit resumes once the limit resets (T6892) ([791b391](https://github.com/teamrig/teamrig/commit/791b391cde6214c2cefd994020e1dc61ace42432))


### Bug Fixes

* **ci:** light checks skip the plugin's tests, with a note, where Claude Code is not installed (T6787) ([583ad87](https://github.com/teamrig/teamrig/commit/583ad874364d2f8652e6cbbd9230c75b6fc72b79))
* **guards:** a Process Start argument the program splits by its own quote rules is a doubt (T2018) ([2204a36](https://github.com/teamrig/teamrig/commit/2204a36ed0fc8f7cbef81d4ad1a12582326bdf78))
* **guards:** read PowerShell's [Diagnostics.Process]::Start as the program it starts (T2018) ([ef9356a](https://github.com/teamrig/teamrig/commit/ef9356a6a80338b9de60abde6096ea96367094fb))
* **ports:** require userHome in HostPermissions.denyLines ([3119d85](https://github.com/teamrig/teamrig/commit/3119d8581c631998db2608263b5a80cb861812bc))
* **push-guard:** Process.Start asks on a quoted or dotted program name and a joined argument array (T2018) ([46d2689](https://github.com/teamrig/teamrig/commit/46d2689ede2811edb2376c88787efd3d9f84e3ae))
* **ship:** the plugin carrier refusal names a carrier wrapped mid-line and a line in neither form (T6542) ([74707e9](https://github.com/teamrig/teamrig/commit/74707e9ccbbbc3c43f95db056b9ca007229427d0))

## [0.556.0](https://github.com/teamrig/teamrig/compare/teamrig-v0.555.1...teamrig-v0.556.0) (2026-12-11)


### Features

* **meeting:** meeting end refuses a turn teamrig started while the owner is still in the meeting ([#921](https://github.com/teamrig/teamrig/issues/921)) ([4d13abb](https://github.com/teamrig/teamrig/commit/4d13abb9bf1abbbb38049700508bba92090f16ee))
* **meeting:** meeting postpone refuses a turn teamrig started while the owner is still in the meeting ([#921](https://github.com/teamrig/teamrig/issues/921)) ([55e7096](https://github.com/teamrig/teamrig/commit/55e7096dca9ee1b114d724f6e202568eedb1fdc2))
* **restore:** mark the prompts teamrig submits and stamp who prompted on the tab's restore entry ([#921](https://github.com/teamrig/teamrig/issues/921)) ([bdfcaa5](https://github.com/teamrig/teamrig/commit/bdfcaa5735d8dda44ae2b30f3a7b7b06c8c1467d))


### Bug Fixes

* **restore:** a prompt mark is taken a few minutes at most after it was set, and goes at its tab's session end ([#921](https://github.com/teamrig/teamrig/issues/921)) ([ab56d63](https://github.com/teamrig/teamrig/commit/ab56d630cc4bab8b0ee02d2b4474a688e4b1b1be))
* **secrets:** a long letters-only part of a token key's name must read as CamelCase words ([#2588](https://github.com/teamrig/teamrig/issues/2588)) ([d860870](https://github.com/teamrig/teamrig/commit/d8608707fc9cb9e90cfce50c3ab63c21feec5bcf))
* **secrets:** a token key's name of words and short sizes passes, with no vendor list ([#2588](https://github.com/teamrig/teamrig/issues/2588)) ([996d8d8](https://github.com/teamrig/teamrig/commit/996d8d83ad1a39af9c30724bdb1d257cc6a7b374))
* **wake:** a wake whose prompt mark cannot be written still wakes, saying so ([#921](https://github.com/teamrig/teamrig/issues/921)) ([79fb8fc](https://github.com/teamrig/teamrig/commit/79fb8fc7eb4dc4a2e1004e974b93f6026c8d03b5))
* **worktree:** wire the git helper only for a key that can push ([#3139](https://github.com/teamrig/teamrig/issues/3139)) ([14b5668](https://github.com/teamrig/teamrig/commit/14b56686d2c0c5f0eb2a50f663480ca553c6de0b))

## [0.555.1](https://github.com/teamrig/teamrig/compare/teamrig-v0.555.0...teamrig-v0.555.1) (2026-12-11)


### Bug Fixes

* **budget:** a reset moved half a week off by an account switch counts the week before it, never from a future time ([#3068](https://github.com/teamrig/teamrig/issues/3068)) ([b7e06ca](https://github.com/teamrig/teamrig/commit/b7e06ca8041da19719e234cad881f27a78448c83))

## [0.555.0](https://github.com/teamrig/teamrig/compare/teamrig-v0.554.0...teamrig-v0.555.0) (2026-12-11)


### Features

* **host:** a host's steps declare its oldest version, read from its own variables (T5587) ([865f153](https://github.com/teamrig/teamrig/commit/865f1539de7c3028c5b502b8574e1d898b869e62))
* **open:** a run program's error output can be kept, its last characters, while it still shows (T5404) ([fd22b85](https://github.com/teamrig/teamrig/commit/fd22b850fa5c5f8a3b7f8910bd7060fe5266c728))
* **plugin-api:** a host's move files may name the folder it keeps for a path, Claude Code's project folder (T6897) ([1bcb3b6](https://github.com/teamrig/teamrig/commit/1bcb3b6298f3755b0ef1ebe2292b47b40e4e63e0))
* **requirements:** check the AI CLI the run is in against its adapter's floor, and restart that one (T5587) ([d8cef76](https://github.com/teamrig/teamrig/commit/d8cef76e0756c907d69bb2d40c164ff9f59ca72c))


### Bug Fixes

* **host:** the Claude Code steps adapter takes Env from the plugin API, and the boundary baseline falls (T5587) ([e2e2f0e](https://github.com/teamrig/teamrig/commit/e2e2f0e6194af23b7a6ff088026a78b1e6c167ca))
* **meeting:** the spotlight frames a tab its host retitled with the session's name (T6868) ([fd94271](https://github.com/teamrig/teamrig/commit/fd94271f7eee66a5e4d1e3ade989f629802c6c28))
* **open:** focus finds a tab its host retitled with the session's name (T6868) ([57c10c5](https://github.com/teamrig/teamrig/commit/57c10c5492224fc1f38f2ba702be6ddbdae803eb))
* **open:** mark a kept-errors run's spawn as shown on purpose, as the hidden-children scan asks (T5404) ([6fe053f](https://github.com/teamrig/teamrig/commit/6fe053fa2dbfe380429e58e8a6feea6fc76ee656))
* **team-move:** a team move rewrites an AI CLI's folder name for a path as it rewrites the path, bundle format 4 (T6897) ([668ff27](https://github.com/teamrig/teamrig/commit/668ff27eb27ad33524ab7b8545a20bb732dd1494))
* **ui:** a failed UI run keeps why in the kit home's ui/last-failure.log, named once by the next teamrig ui (T5404) ([222fd29](https://github.com/teamrig/teamrig/commit/222fd298ea90076366c1f5572e653b1481821657))

## [0.554.0](https://github.com/teamrig/teamrig/compare/teamrig-v0.553.0...teamrig-v0.554.0) (2026-12-11)


### Features

* **cli:** teamrig overview lists the owner's decisions and the leaders' calls since the last meeting (T5682) ([d990827](https://github.com/teamrig/teamrig/commit/d990827f7932e886569cb2494f6aa546ea0ff5eb))
* **interface:** teamrig read serves the owner's decisions and the leaders' calls as a decisions document, interface 1.20 (T5682) ([738e364](https://github.com/teamrig/teamrig/commit/738e3646693db159a3bef80b8dd1129547ba5f53))
* **permissions:** teamrig overview stays off the read route until the security reviewer reads it (T5682) ([61f4378](https://github.com/teamrig/teamrig/commit/61f4378e966c4e8eaa722107d19834f3b8bddb04))
* **register:** replay the owner's decisions and the leaders' calls in a window, each change from and to (T5682) ([3352973](https://github.com/teamrig/teamrig/commit/33529738c5b1773f66ef78723487232a0217c326))

## [0.553.0](https://github.com/teamrig/teamrig/compare/teamrig-v0.552.0...teamrig-v0.553.0) (2026-12-11)


### Features

* **config:** secretGuard.fixtureSkip, the owner's off switch for the likely-fixture skip (T5803) ([6804d57](https://github.com/teamrig/teamrig/commit/6804d572ffdd241d47ec4456ebead45ef6bbdb0c))
* **install:** the install script takes --channel preview, moving the kit on through its own kit update (T6211) ([2868b5b](https://github.com/teamrig/teamrig/commit/2868b5b235f20a68c8b4428a29a6b0abd5afcfa8))
* **install:** the install script takes a first word install, and points any other word at the installed teamrig (T6211) ([24752fc](https://github.com/teamrig/teamrig/commit/24752fce2cd8ec55a796d654197d0a6e221df811))
* **install:** the npm package's install clones nothing when the kit home runs its release, and never moves the kit down (T6211) ([2673a49](https://github.com/teamrig/teamrig/commit/2673a494a10c62f23c8410a9894d4ce8bc92568e))
* **install:** the npm package's install clones the release it was cut from by its tag, checking the commit (T6211) ([9f96af0](https://github.com/teamrig/teamrig/commit/9f96af0ea0120e5352b5ac3b8406931bfd1d5ae0))
* **install:** with no --host the install script sets up every AI CLI found, through setup hosts (T6211) ([a1c7545](https://github.com/teamrig/teamrig/commit/a1c7545e5278abce69ac1df3dfdad821a2d1b7f6))
* **secret-guard:** a likely test fixture a read or search showed is masked and logged with no rotation task (T5803) ([a2c2bf6](https://github.com/teamrig/teamrig/commit/a2c2bf65a77b5628e314244f589bbe25563968be))
* **secret-guard:** judge which assigned-secret hits are likely test fixtures (T5803) ([8f2a3c8](https://github.com/teamrig/teamrig/commit/8f2a3c870cdb96d16ab763ea256d557140272f27))
* **secret-guard:** the incident log marks a fixture line, which never stands for the day's task (T5803) ([13f107c](https://github.com/teamrig/teamrig/commit/13f107cf2865a6ce462e31fae5c9b9a2e012ba6e))
* **secret-guard:** the redactor names every shape that found each value (T5803) ([7e96fcd](https://github.com/teamrig/teamrig/commit/7e96fcda7a4fd3cdbc43e0609e5e55baf9312508))


### Bug Fixes

* **github:** a moved team's GitHub watch starts no more, and a running one stops at its next round (T6844) ([c82f98c](https://github.com/teamrig/teamrig/commit/c82f98cf3827cddd684040a198117d0e44665332))
* **install:** the install script starts with a node line, so the npm package's bin runs on Linux and macOS (T6211) ([ef9ee54](https://github.com/teamrig/teamrig/commit/ef9ee548b625b9e6bcd7ff26cb5bfff9e955e03c))
* **issues:** issue similar names an issue two tasks mirror once, at its best score (T6612) ([5d845cb](https://github.com/teamrig/teamrig/commit/5d845cbc923a3687a2179daae274110a30f6f596))
* **queue:** hold a step already in line through the queue cutoff (T2896) ([2c1c75f](https://github.com/teamrig/teamrig/commit/2c1c75f13dc0996f83deddcd8ba3b9599d7c8438))
* **restore:** the logon restore reopens no session of a team that moved to another machine (T6844) ([bd1f747](https://github.com/teamrig/teamrig/commit/bd1f74776ad76914ebe7c692da1df6fecb449e5e))
* **secret-guard:** the fixture skip trusts only where the call shows a result came from (T5803) ([8779778](https://github.com/teamrig/teamrig/commit/87797786445c9b4a44ffe8cc9395d114fa1142b2))
* **team-move:** a moved team's launch and idle reopen are refused, its close still runs (T6844) ([7ee886a](https://github.com/teamrig/teamrig/commit/7ee886a049eaabd46996767d2f045c5bdcefe675))
* **team-move:** the moved guard leaves a --team that is no team id to the command's own usage error (T6844) ([6acf6e4](https://github.com/teamrig/teamrig/commit/6acf6e4e16d9fa6dd99637aa45f84971efe8b03e))
* **test-run:** the group stop takes a group-signal port, so its specs run on every OS and none is skipped (T6884) ([dd48c70](https://github.com/teamrig/teamrig/commit/dd48c700fe990c9ece0b851aed16fde043ac4bb0))
* **testing:** the fake disk resolves a drive or relative path to itself (T5803) ([46f1705](https://github.com/teamrig/teamrig/commit/46f170553a6b22b69c95eaa1cd39368a94f995a2))


### Performance Improvements

* **cli:** the CLI start wires the terminal programs without the conformance kit (T6807) ([ec787ee](https://github.com/teamrig/teamrig/commit/ec787ee6a3688bc3bea68383fb17cba8119d9dea))
* **hooks:** a guard reads the tab's session without loading the inbox command (T6807) ([0f161ff](https://github.com/teamrig/teamrig/commit/0f161ffd1def2b885d545cbd7ea7dc8a10fb9b20))
* **hooks:** a tool's end finds its session and inbox without the wake and inbox commands (T6807) ([f210473](https://github.com/teamrig/teamrig/commit/f2104739d0cd3ecdf04bcfe0d0d9823263e66259))
* **hooks:** each guard's hook loads only its own module (T6807) ([0783191](https://github.com/teamrig/teamrig/commit/07831910ff116eb59f4a67e2306427b7331e18c2))
* **hooks:** hook guards loads each member's module only when it runs it (T6807) ([a042e40](https://github.com/teamrig/teamrig/commit/a042e4019d691b348d2afadfac523ef4db2848f5))

## [0.552.0](https://github.com/teamrig/teamrig/compare/teamrig-v0.551.0...teamrig-v0.552.0) (2026-12-10)


### Features

* **plugin-api:** a chat send may come to unknown, and a refusal says whether the app refused the marks ([#2806](https://github.com/teamrig/teamrig/issues/2806)) ([9d85b38](https://github.com/teamrig/teamrig/commit/9d85b3840e4f3b94971cac614eab48ebc375b503))
* **plugin-api:** the chat connector kind, its port types and the fake chat connector ([#2806](https://github.com/teamrig/teamrig/issues/2806)) ([867b207](https://github.com/teamrig/teamrig/commit/867b2072f43fa28a4bb4bc496fe4781e7c4ba201))


### Bug Fixes

* **plugin-api:** a chat connector's other keys follow its name after a dot, which no connector id holds ([#2806](https://github.com/teamrig/teamrig/issues/2806)) ([fc2c3b2](https://github.com/teamrig/teamrig/commit/fc2c3b2d88c70b208eb64a9d9c407a262a44b74a))

## [0.551.0](https://github.com/teamrig/teamrig/compare/teamrig-v0.550.1...teamrig-v0.551.0) (2026-12-10)


### Features

* **cases:** a file store for case records under the team home ([#2931](https://github.com/teamrig/teamrig/issues/2931)) ([6b2140d](https://github.com/teamrig/teamrig/commit/6b2140d6234ed7d68300480d0035f340f7ccfde5))
* **cases:** case record format, header checks and its JSON schema ([#2931](https://github.com/teamrig/teamrig/issues/2931)) ([3f04450](https://github.com/teamrig/teamrig/commit/3f0445052464a526540bc6f08428a14514181136))
* **test-run:** a run silent past tests.idleStopSeconds is stopped with its whole tree and fails ([#1532](https://github.com/teamrig/teamrig/issues/1532)) ([758affe](https://github.com/teamrig/teamrig/commit/758affec3953e17a96bbd6e71486953b49eec481))


### Bug Fixes

* **budget:** match a Windows home folder without case ([#3189](https://github.com/teamrig/teamrig/issues/3189)) ([7ef98be](https://github.com/teamrig/teamrig/commit/7ef98bec5108ac9044b2a61247001de7f231d7c7))
* **cases:** a heading line after any indent the section reader trims is escaped ([#2931](https://github.com/teamrig/teamrig/issues/2931)) ([58866e1](https://github.com/teamrig/teamrig/commit/58866e1ec0558d2ff6815d077e50a97e41377922))
* **cases:** the store refuses a misfiled header and a bad time, and keeps a heading line inside its section ([#2931](https://github.com/teamrig/teamrig/issues/2931)) ([18d4325](https://github.com/teamrig/teamrig/commit/18d432512fa63bcfdceb6e5d752f963725691a1c))
* **queue:** a queue told to end stops its running step and the step's tree first ([#1532](https://github.com/teamrig/teamrig/issues/1532)) ([efe903b](https://github.com/teamrig/teamrig/commit/efe903b46f9c46896e27aaa39795e147590869f4))
* **test-run:** a queued run's watch starts on the queue's start line prefix, not its full label ([#1532](https://github.com/teamrig/teamrig/issues/1532)) ([3846267](https://github.com/teamrig/teamrig/commit/38462672a413cfd8c57ae775fcd0ba5d96604995))
* **test-run:** a queued teamrig test times its silence from its step's start, not its wait in the queue ([#1532](https://github.com/teamrig/teamrig/issues/1532)) ([e80304c](https://github.com/teamrig/teamrig/commit/e80304c92e8df81085c7724cf154f293e6e6a5e4))
* **test-run:** the idle stop sends SIGTERM before SIGKILL, so a queued step ends with it ([#1532](https://github.com/teamrig/teamrig/issues/1532)) ([fafd625](https://github.com/teamrig/teamrig/commit/fafd625cc55167a5d57b0b00af4cc9515351b615))

## [0.550.1](https://github.com/teamrig/teamrig/compare/teamrig-v0.550.0...teamrig-v0.550.1) (2026-12-10)


### Bug Fixes

* **guard:** build the guard entry's host in a tested module, so its coverage never hangs on host load (T6851) ([4c2054c](https://github.com/teamrig/teamrig/commit/4c2054c626993faa92e67546b8c8a7083910d46b)), closes [#3266](https://github.com/teamrig/teamrig/issues/3266)
* **guards:** the commit guard asks about a word only known when it runs that may turn the hooks off (T4163) ([a973357](https://github.com/teamrig/teamrig/commit/a973357c6a1e71a6026be7f169a5e81a8375a13c))
* **hooks:** the handover guard refuses every handover write from a tab bound to no session (T6680) ([5a65e07](https://github.com/teamrig/teamrig/commit/5a65e0756e46a15a7869756fe8458547aa0b88e6))
* **register:** a task another session waits on starts past its class's spent share (T6455) ([56615fd](https://github.com/teamrig/teamrig/commit/56615fd3a57bc7de6b54d8ea84c32a8c098a126c))

## [0.550.0](https://github.com/teamrig/teamrig/compare/teamrig-v0.549.0...teamrig-v0.550.0) (2026-12-10)


### Features

* **open:** open, restore and restart lines say when the focus did not come back (T6723) ([3254018](https://github.com/teamrig/teamrig/commit/3254018ab850b61a666d2d1415111f92b6f82650))
* **plugin-api:** an open answers focusLost when the terminal could not hand the focus back (T6723) ([fc8a9e2](https://github.com/teamrig/teamrig/commit/fc8a9e27210f1e249ff0121305635595c49eb573))

## [0.549.0](https://github.com/teamrig/teamrig/compare/teamrig-v0.548.1...teamrig-v0.549.0) (2026-12-10)


### Features

* **check:** check reads the inboxes of owners with an unanswered ask and raises ANSWERED? (T6311) ([842ee54](https://github.com/teamrig/teamrig/commit/842ee5476f0d3d00c187b92775e4f9033775bd7c))
* **hooks:** a handover write guard keeps each session to its own handover (T6385) ([50bfa93](https://github.com/teamrig/teamrig/commit/50bfa933a328b93acd5d47a8c67c90242f84c792))
* **hooks:** the pass record hook refuses a file tool's write of a handover not the tab's own (T6385) ([0daf65c](https://github.com/teamrig/teamrig/commit/0daf65cea89f86bb9cb98c4611e43fadf45e7aab))
* **inbox:** read who posted a line and whether it names a task (T6311) ([ce3b21f](https://github.com/teamrig/teamrig/commit/ce3b21f2975aca461531e4557ae6803630fe0e1e))
* **register:** ANSWERED? flags a wait its party answered by inbox line, not in the register (T6311) ([fae6e1c](https://github.com/teamrig/teamrig/commit/fae6e1c6d1d73097c0f9ceefb72f14ac3d2bdbbf))
* **team-move:** a --skip-file line reads a reason after its path, behind a space and # (T6653) ([de0e21d](https://github.com/teamrig/teamrig/commit/de0e21df9602e5913ad4ef2ccf0982dbaf807a6b))
* **team-move:** team export takes the paths to leave out from a --skip-file list (T6653) ([a1f7134](https://github.com/teamrig/teamrig/commit/a1f713461264c112ec697a7c7bd1871f8b35fb83))


### Bug Fixes

* **ci:** spawnRun quotes a verbatim program path, so one holding a space starts (T6847) ([4a52798](https://github.com/teamrig/teamrig/commit/4a527980215d7a145de4bf3c7958e399cd724610)), closes [#3261](https://github.com/teamrig/teamrig/issues/3261)

## [0.548.1](https://github.com/teamrig/teamrig/compare/teamrig-v0.548.0...teamrig-v0.548.1) (2026-12-09)


### Bug Fixes

* **secret-guard:** refuse a write to the host's credential store under any name (T6681) ([1cebe41](https://github.com/teamrig/teamrig/commit/1cebe4108d59660e79ff47772c0dfbfd15710a5e))

## [0.548.0](https://github.com/teamrig/teamrig/compare/teamrig-v0.547.1...teamrig-v0.548.0) (2026-12-09)


### Features

* **budget:** budget --burn splits the use outside the team by folder and by what started the turns ([#3070](https://github.com/teamrig/teamrig/issues/3070)) ([da9d1c8](https://github.com/teamrig/teamrig/commit/da9d1c8e42976aac863069330e76f4360a4e8ff6))
* **budget:** the use outside the team is broken down by folder, the 8 with the most W on lines of their own ([#3070](https://github.com/teamrig/teamrig/issues/3070)) ([7e8b7c5](https://github.com/teamrig/teamrig/commit/7e8b7c59f9e7d0eb9a4e841f74be7e9cc36532de))
* **plugin-api:** a host session's files may name the place it ran, Claude Code's project folder with worktrees folded and home as ~ ([#3070](https://github.com/teamrig/teamrig/issues/3070)) ([8c44ae2](https://github.com/teamrig/teamrig/commit/8c44ae267c5ac28c638597983466dd9de12dc611))


### Bug Fixes

* **push-guard:** read the held text of a launched shell's words other than its script (T6606) ([5d6e972](https://github.com/teamrig/teamrig/commit/5d6e97271149b64ccb574099987b7dc8d83cee35))

## [0.547.1](https://github.com/teamrig/teamrig/compare/teamrig-v0.547.0...teamrig-v0.547.1) (2026-12-08)


### Bug Fixes

* **push-guard:** keep a refspec's doubt when another refspec pushes a protected branch (T6682) ([8cbdf30](https://github.com/teamrig/teamrig/commit/8cbdf30bb61db7d21287c9f2a7fa3844aef61806))
* **push-guard:** read an unquoted glob as a word the shell may turn into file names (T6682) ([2307512](https://github.com/teamrig/teamrig/commit/2307512496f38e7d40bba5061cd963227008278c))
* **secret-guard:** a git pathspec that excludes a path names nothing it prints (T6689) ([aa2e2f6](https://github.com/teamrig/teamrig/commit/aa2e2f6f57b43f0de4dcbdeaaf0958ba29a42b9f))
* **secret-guard:** crossings are counted per name (T5446) ([b9cd23a](https://github.com/teamrig/teamrig/commit/b9cd23adc1844b875d038ecbf52e52a5d709b891))

## [0.547.0](https://github.com/teamrig/teamrig/compare/teamrig-v0.546.0...teamrig-v0.547.0) (2026-12-08)


### Features

* **budget:** --usage --by session, project or task: where a range's W went ([#3114](https://github.com/teamrig/teamrig/issues/3114)) ([44e83fe](https://github.com/teamrig/teamrig/commit/44e83fece035d412e4082026ff2a8334a554ae1f))
* **budget:** budget --usage lists at most 20 rows a cut, the rest on one other row ([#3114](https://github.com/teamrig/teamrig/issues/3114)) ([8edc5db](https://github.com/teamrig/teamrig/commit/8edc5dbe3d84128d66720a256c34928004523a41))


### Bug Fixes

* **budget:** --usage ranges end at the last closed day, so trends compare like days ([7986c06](https://github.com/teamrig/teamrig/commit/7986c066933c3c96e297c21283c7347a9b5652c3))
* **budget:** budget --usage --by project shows the home folder as ~ on every OS ([#3114](https://github.com/teamrig/teamrig/issues/3114)) ([6a3a9ff](https://github.com/teamrig/teamrig/commit/6a3a9ffdb7a80a7b2b1328e8002109ed9d7d3872))
* **budget:** budget --usage weighs W as budget counts it before pricing a share of the week ([#3114](https://github.com/teamrig/teamrig/issues/3114)) ([a03cfb8](https://github.com/teamrig/teamrig/commit/a03cfb8bbcfc5f5f5c874be48ab3ed47cd8d253c))
* **core:** a program run ends at its time limit even when a child it left holds its output open (T6040) ([6286570](https://github.com/teamrig/teamrig/commit/6286570dd865819d22a6959b36fc71fb1844cacd))
* **idle:** name no reopened tab HOOKLESS once its resumed session no longer runs (T6038) ([00ad564](https://github.com/teamrig/teamrig/commit/00ad564e924407dfda751f2c0001fdbce1109c5c))
* **queue:** a step's output reaches its log through pipes on Windows, so git's sh can write to it (T6688) ([3e768a4](https://github.com/teamrig/teamrig/commit/3e768a4cb1709fadfbada6fb30423eb25340f17a))
* **team-move:** a granted approval on a team left behind says how to keep its task moving (T6781) ([3b2d053](https://github.com/teamrig/teamrig/commit/3b2d053d83e93c4d14b0862cb7e3e22c53faee16))
* **team-move:** team export names the OS error of a file it could not read (T6781) ([232a450](https://github.com/teamrig/teamrig/commit/232a4506ea73d17a0ee7886a41acd8acc2a607bd))
* **team-move:** team import names why a bundle file could not be read (T6781) ([6db4420](https://github.com/teamrig/teamrig/commit/6db442087e8d99d0a88fa1cc6396edf769785323))
* **team-move:** team import passes a config's _note comment keys the loader ignores (T6781) ([7e3b4ca](https://github.com/teamrig/teamrig/commit/7e3b4cad00d1519b0325fc64b5161343f6335f34))

## [0.546.0](https://github.com/teamrig/teamrig/compare/teamrig-v0.545.0...teamrig-v0.546.0) (2026-12-08)


### Features

* **plugin-api:** a plugin store names the steps that install a plugin (T6211) ([3e1186a](https://github.com/teamrig/teamrig/commit/3e1186a6157471665b4434a2993b8ec507fe5343))
* **setup:** setup hosts sets teamrig up in every AI CLI found on PATH (T6211) ([b133b58](https://github.com/teamrig/teamrig/commit/b133b58902a61a3727a9be2dd7aa76ef0f1dbf75))
* **state:** wakes and idle-pass logs move records over 14 days old to the archive (T4689) ([fdf89bb](https://github.com/teamrig/teamrig/commit/fdf89bbaf3f87a4a6460230623bdf4586588a77b))


### Bug Fixes

* **hooks:** the config guard passes a config.json in the kit home that reaches no team config ([#2199](https://github.com/teamrig/teamrig/issues/2199)) ([bcf9bab](https://github.com/teamrig/teamrig/commit/bcf9bab0416a577a6cea35badc884755050fc3f3))
* **hooks:** the picker guard's drop-cd refusal names the cd it found (T6731) ([bb9e833](https://github.com/teamrig/teamrig/commit/bb9e833ad99e0e4805ab3bc4f3579b2609b7c9d8))
* **terminal:** keep-focus restores the tabs once Windows Terminal selected the new one, and hands the foreground back (T6723) ([555229b](https://github.com/teamrig/teamrig/commit/555229b051c603f535628cb8ec9373dd0a831e93))
* **update:** a failed plugin step is named by the host's own program (T6211) ([f7fc4da](https://github.com/teamrig/teamrig/commit/f7fc4da6f426bef3c149407962865b43d768c0e8))

## [0.545.0](https://github.com/teamrig/teamrig/compare/teamrig-v0.544.0...teamrig-v0.545.0) (2026-12-08)


### Features

* **ci:** a glossary gives port, adapter, connector and plugin one meaning each, held by a term check (T5458) ([b726231](https://github.com/teamrig/teamrig/commit/b7262316840959237a9d2ebb10f6b9c82fcb2c88))
* **cli:** meeting postpone moves a booked meeting, or ends the daily one and books its open cards (T2775) ([fb25716](https://github.com/teamrig/teamrig/commit/fb2571608fea492ae6b5a1f6a0a03bbf389d0dc3))
* **meeting:** the answered cards of a meeting by any session, and the delay and rest a postpone books (T2775) ([7daad16](https://github.com/teamrig/teamrig/commit/7daad165067dea33597af8adefe199edc2af033d))
* **model-range:** resolve a range's band and clamp a launch into it (T5959) ([cabc2f3](https://github.com/teamrig/teamrig/commit/cabc2f35b1a426209784ba33092c5ca79ff5aebc))
* **models:** a host's model ladder (T5959) ([f37eeb8](https://github.com/teamrig/teamrig/commit/f37eeb856a2adbca4dc5610187e9f14ee3910036))
* **queue:** a host-wide process sample that running steps share (T6353) ([9ad2584](https://github.com/teamrig/teamrig/commit/9ad25840c96eaba1ab4cb58b021dad2108bd1dff))
* **queue:** memory watches sample the host's processes through the shared list (T6353) ([718a854](https://github.com/teamrig/teamrig/commit/718a854e6102d1382c0a2760b67db851ce981466))
* **queue:** the CLI's memory watches share the host's process sample (T6353) ([272541d](https://github.com/teamrig/teamrig/commit/272541d12fccb8df9bead4bbbc6e82ccb39aa31b))
* **rules:** rule 11 gives every hand step numbered steps (T2973) ([68fa708](https://github.com/teamrig/teamrig/commit/68fa708dee2c196dbabe60937387ddab5474b2d3))
* **skills:** every hand step comes with a numbered guide (T2973) ([9ab095a](https://github.com/teamrig/teamrig/commit/9ab095a82f24165e97b4bd3d1d602b59c2b33caa))
* **skills:** the plugin ships the intake skill for maintainers, in neutral words (T3191) ([c405b88](https://github.com/teamrig/teamrig/commit/c405b88d5ee680b0e0f7f71007adb339668c6d69))
* **team-move:** team export names each file it does not know in an UNKNOWN line (T6651) ([93267ce](https://github.com/teamrig/teamrig/commit/93267ce4250d123af282fe48c08e00945533d7ad))


### Bug Fixes

* **antigravity:** update teamrig by its own kit and skills copy, not a marketplace agy lacks (T6685) ([c2e00d3](https://github.com/teamrig/teamrig/commit/c2e00d328c98fead0deb195984dc0f5927b2e7ba))
* **cli:** step and connector-load messages say connector or adapter, never connector adapter (T5458) ([3228ee2](https://github.com/teamrig/teamrig/commit/3228ee2239cbbe47fc26a7fe02e053032c1a4b39))
* **guards:** a slashless Grep glob that spells a secret's name reads at any depth (T2882) ([c9505da](https://github.com/teamrig/teamrig/commit/c9505da108d807170928af132434591351df822b))
* **hooks:** a prompt hook sweeps carried tool-end files a day old (T6331) ([50861b1](https://github.com/teamrig/teamrig/commit/50861b1c0f50541e0e2997404a8dc8555f606038))
* **hooks:** the install guard keeps teamrig's skills a host copies into its own skills folder (T5632) ([4d4b6af](https://github.com/teamrig/teamrig/commit/4d4b6affc122efd54bfab472b6abe18e3a7a6f6a))
* **register:** the issue migrate holder's refusal on a task kept local names the mark, not the role (T5220) ([16a628f](https://github.com/teamrig/teamrig/commit/16a628fb95e3912ac754f71c4fdac177f1315dd7))
* **secret-guard:** a line that only lists or searches files may name a store API ([#2200](https://github.com/teamrig/teamrig/issues/2200)) ([f0dcfb4](https://github.com/teamrig/teamrig/commit/f0dcfb4120fd26378fe510dc12d2afbb156d8cc3))
* **settled-install:** hold a reopen until every script the hooks run is there (T1854) ([98f3d5d](https://github.com/teamrig/teamrig/commit/98f3d5d03ea5dbf7abf8035ebce95f29c968e560))
* **ship:** re-run a leg no runner came for up to the re-run cap, each with a fresh window (T6492) ([c7b77ca](https://github.com/teamrig/teamrig/commit/c7b77ca81c23bd0c94fa0bb32aa7222d50f392ff))
* **ship:** teamrig-pane's merge requires its Node 24 test jobs again, its main runs Node 24 only (T5288) ([1f2a2a3](https://github.com/teamrig/teamrig/commit/1f2a2a37d55a98dfbf6c2ce73f62cf0aa0871f13))
* **team-move:** team export takes --team, and the person's own run needs no session (T6716) ([81520af](https://github.com/teamrig/teamrig/commit/81520af4568678b5d7553ed6492a70ccfac8c716))
* **team-move:** team import runs in the person's own terminal on a fresh machine, with no team or session (T6716) ([705b023](https://github.com/teamrig/teamrig/commit/705b0232bbf00132915da0aa7056d4d5d16a2aab))

## [0.544.0](https://github.com/teamrig/teamrig/compare/teamrig-v0.543.0...teamrig-v0.544.0) (2026-12-07)


### Features

* **install:** the install script gives each host teamrig's skills after its hooks (T5641) ([6c2d334](https://github.com/teamrig/teamrig/commit/6c2d33484813beba2ca02c7d6f00002c3e3af6c3)), closes [#2476](https://github.com/teamrig/teamrig/issues/2476)


### Bug Fixes

* **conformance:** a host's plugin update step must name the plugin, not a marketplace (T6580) ([c04c9a8](https://github.com/teamrig/teamrig/commit/c04c9a8db6e7fc5dd163a161ec791b3dca3d8393))
* **docs:** the reboot picture's countdown drops every carriage return, not only the first (T6552) ([4c0695f](https://github.com/teamrig/teamrig/commit/4c0695f46a9c85ca9f2c6dcaba609c381bc4333d))
* **ship:** ship.ts merge --preflight judges the head, note and approval before the host (T6679) ([92fde49](https://github.com/teamrig/teamrig/commit/92fde49da5a17fa2a44a951e34b56dba023f62a9))
* **team:** team export carries each session's thread read marks, a folder of one file per session (T6650) ([5ded0dc](https://github.com/teamrig/teamrig/commit/5ded0dc6be317a5e84020a6a88e76590f9f54070))

## [0.543.0](https://github.com/teamrig/teamrig/compare/teamrig-v0.542.0...teamrig-v0.543.0) (2026-12-07)


### Features

* **hosts:** a move files port names the AI CLI folders a team's move carries (T6608) ([d7052ed](https://github.com/teamrig/teamrig/commit/d7052ed61ed71c10123419904bee489633d9bb32))
* **team-move:** team export carries the AI CLI's own files a move needs (T6608) ([28215b1](https://github.com/teamrig/teamrig/commit/28215b11aa3a7299c841f96d4099e2b8a5da1194))
* **team-move:** team import --undo takes back the AI CLIs' own files the import wrote (T6608) ([2ca66fc](https://github.com/teamrig/teamrig/commit/2ca66fc100d576189db776011380cbfec81e6a55))
* **team-move:** team import --yes writes the AI CLIs' own files and lists them in the import record (T6608) ([fbe3e75](https://github.com/teamrig/teamrig/commit/fbe3e757e1d85474966c5ae02b0887c492253fb8))
* **team-move:** team import plans an AI CLI's own files (T6608) ([ebeec2c](https://github.com/teamrig/teamrig/commit/ebeec2c3bd1d10c1ec5e97353ffc8abc9d22a33c))
* **team-move:** the bundle manifest reads an AI CLI's own files (T6608) ([7ab0d49](https://github.com/teamrig/teamrig/commit/7ab0d496198da8639de8968236be993e9bd4537b))
* **team-move:** the import plans where an AI CLI's own files land on this machine (T6608) ([fb3e19e](https://github.com/teamrig/teamrig/commit/fb3e19efe4b7d7bc361be93ed1ebcc17416694e8))


### Bug Fixes

* **open:** refuse to open a session while the system cannot tell whether its recorded process still runs (T4041) ([9bfab7d](https://github.com/teamrig/teamrig/commit/9bfab7d624378cee61c4d257d56cc00888b1baba))
* **push-guard:** a push with no refspec to a remote set to mirror is refused as the forced mirror push it is (T1938) ([e4fef8d](https://github.com/teamrig/teamrig/commit/e4fef8dfdfc98939f6198335099bc20c7319099e))
* **push-guard:** a softening option counts only when every option word is written out (T2031) ([eb047f6](https://github.com/teamrig/teamrig/commit/eb047f6c7a1426a113b58707f443ce13e8e62159))
* **restart:** the forked-worker check reads the live-run look, unknown as no fork (T4041) ([78b19d8](https://github.com/teamrig/teamrig/commit/78b19d83e4bfb5294545556eef710a75b2f65654))
* **secret-guard:** a search pattern is a pattern, not a file, in git grep and after -e (T2175) ([235e7e5](https://github.com/teamrig/teamrig/commit/235e7e50238f4b026337f08c5e6ee514cbf81e42)), closes [#853](https://github.com/teamrig/teamrig/issues/853)
* **testing:** a local test server closes each connection with its answer (T5576) ([c564318](https://github.com/teamrig/teamrig/commit/c564318f77c1f2f9f54a27ba062d87df862048a8))

## [0.542.0](https://github.com/teamrig/teamrig/compare/teamrig-v0.541.1...teamrig-v0.542.0) (2026-12-07)


### Features

* **config:** autoUpdate.suggestedChannel shows a team's members once the line that turns kit auto-update on (T6180) ([cc12e33](https://github.com/teamrig/teamrig/commit/cc12e333353639b041fbe45e2954db38fa96514f))
* **kit:** a session start installs the chosen channel's verified release by itself when kit auto-update is on (T6180) ([92fb6a3](https://github.com/teamrig/teamrig/commit/92fb6a3c052d0279a7cac406c4d09635a38f287c))
* **kit:** kit auto-update records the person's choice that a session start installs releases by itself (T6180) ([6968fab](https://github.com/teamrig/teamrig/commit/6968fab337cafcafa893ad81b59d4f16962dd410))


### Bug Fixes

* **antigravity:** resume a session by agy --conversation, the flag every studied version names (T6579) ([7c9117d](https://github.com/teamrig/teamrig/commit/7c9117dc392cd721cacafe804892f30db0612b37))
* **idle:** the idle pass wakes and reopens a session only for work the WIP rule lets it start (T6534) ([6cf9060](https://github.com/teamrig/teamrig/commit/6cf9060d1ae2f282456942a2b2dada09e4fca1b0))
* **keep-working:** the keep-working push judges a start by the shared start gate, near-term prep included (T6534) ([90b0c68](https://github.com/teamrig/teamrig/commit/90b0c68ef4acab5a1f9eb19c130388f839a8eeb3))
* **kit:** the auto-install record keeps only release versions, so a start never prints another writer's text (T6180) ([1247263](https://github.com/teamrig/teamrig/commit/1247263a249c6333b9714f1f995f76bc4707dbb6))
* **queue:** a ship step lets the host lock go while it waits to read the ship tool again (T4663) ([f6174f2](https://github.com/teamrig/teamrig/commit/f6174f2db4a22b757bc80b19dcc1479b1f54b322))
* **queue:** two spellings of one repository's git folder share its ship slot (T4593) ([541f587](https://github.com/teamrig/teamrig/commit/541f5876852bd68ee682d3d3ff333275cd814a44))
* **ship:** the ship tool's code holds every module run.ts loads by an inline import() (T4593) ([9c31dea](https://github.com/teamrig/teamrig/commit/9c31dea53ac0ccbaf905a76e94268e22becd000d))
* **ship:** the ship tool's code holds moved-guard.ts, which run.ts loads inline for every write (T4593) ([879b8c8](https://github.com/teamrig/teamrig/commit/879b8c8629f7e103592e78edb3589c354c65e002))

## [0.541.1](https://github.com/teamrig/teamrig/compare/teamrig-v0.541.0...teamrig-v0.541.1) (2026-12-07)


### Bug Fixes

* **key:** a Windows credential read that fails names PowerShell's error, not its #&lt; CLIXML header (T6603) ([203eeb9](https://github.com/teamrig/teamrig/commit/203eeb9cf4a6e8365d8fc6522c2b617a2ddeb788))
* **ship:** the keychain read names PowerShell's error, not its #&lt; CLIXML header (T6603) ([01b2581](https://github.com/teamrig/teamrig/commit/01b2581530d3ebd91435c321bb03b23c9319eb92))

## [0.541.0](https://github.com/teamrig/teamrig/compare/teamrig-v0.540.1...teamrig-v0.541.0) (2026-12-06)


### Features

* **team:** team export --skip leaves out any file or folder, before every check, and refuses a path it never matches (T6642) ([633450b](https://github.com/teamrig/teamrig/commit/633450bdb46fdb09500fe03ea01a00e132149e6c))
* **team:** team export carries a binary file byte for byte, bundle format 2 (T6642) ([a714ee7](https://github.com/teamrig/teamrig/commit/a714ee7e5648f2ea7d095132ac4bb983d2b7cc63))


### Bug Fixes

* **overlay:** load an overlay package from its install folder's node_modules alone, never an ancestor's (T6616) ([0938a98](https://github.com/teamrig/teamrig/commit/0938a98cfb6a7079663db4f60cd35ad1bd2e19ca))
* **overlay:** make the headless terminal with the proposed API its buffer needs (T6118) ([cfb35b5](https://github.com/teamrig/teamrig/commit/cfb35b520d70131c05b9d011fd9e1e6404ed179a))
* **overlay:** open.overlayKey refuses Ctrl+C, D, Z, S and Q (T6595) ([af9b5a3](https://github.com/teamrig/teamrig/commit/af9b5a3c247bab49c98908561433f9e5d471b855))
* **overlay:** read the overlay key and Esc in Windows' win32-input-mode (T6118) ([e1fce57](https://github.com/teamrig/teamrig/commit/e1fce5765d80d44adf6233c7ff828eeb985ff154))
* **ship:** repos.json names the pane's teamrig-ui release branch and both plugin manifests (T6601) ([ff4e785](https://github.com/teamrig/teamrig/commit/ff4e785fc37865e6865733b3c05d4dae2ac6ba3b))
* **team:** a path under no root is listed once per file and carried as written, never a stop (T6642) ([ffd695c](https://github.com/teamrig/teamrig/commit/ffd695c20c1d115a69c60633b84fdf31da154e77))
* **team:** export and import share one file cap, raised to 64 MiB, so a team's acts log past 8 MiB moves (T6642) ([c6c9888](https://github.com/teamrig/teamrig/commit/c6c9888b8d76fdb1be05075ea86ee674acfd76ec))
* **team:** the export's path scan skips a token's tail, a server with no share, a bare drive and /dev paths (T6642) ([631908e](https://github.com/teamrig/teamrig/commit/631908e1814f78f898f9f982bf1c922321f059a7))

## [0.540.1](https://github.com/teamrig/teamrig/compare/teamrig-v0.540.0...teamrig-v0.540.1) (2026-12-06)


### Bug Fixes

* **ci:** release promote starts on a workflow_run only from this repository's own run (T6269) ([b693601](https://github.com/teamrig/teamrig/commit/b693601197c3e543d2fede84ee868482db0750d5))

## [0.540.0](https://github.com/teamrig/teamrig/compare/teamrig-v0.539.0...teamrig-v0.540.0) (2026-12-06)


### Features

* **cli:** team import lists SUPPLIED keys and takes --drop-keys (T6035) ([fdda02f](https://github.com/teamrig/teamrig/commit/fdda02fb456d3dc6f75305a84e7a2739c0839c98))
* **team-move:** list the week keys a re-parented team's new parent would supply (T6035) ([9a64a7b](https://github.com/teamrig/teamrig/commit/9a64a7b7e52b63643ce2f88ff4d3888ec58285f1))

## [0.539.0](https://github.com/teamrig/teamrig/compare/teamrig-v0.538.0...teamrig-v0.539.0) (2026-12-05)


### Features

* **cli:** refuse every write of a team marked moved to another machine (T6037) ([3dd3633](https://github.com/teamrig/teamrig/commit/3dd36331cf9f73df540c8632f8fc42f217881961))
* **cli:** team moved and team unmove freeze and thaw a team moved to another machine (T6037) ([822af1c](https://github.com/teamrig/teamrig/commit/822af1c01abd78bdaa961f9888e235ff9da7710e))
* **config:** only the owner changes a team's moved mark, so no session thaws a frozen team (T6037) ([0325e3e](https://github.com/teamrig/teamrig/commit/0325e3e414c6d2d48ad656f7e78fccc8032ba58a))
* **config:** open.overlay, off by default, turns the task view overlay on for session starts (T6118) ([a32f5b3](https://github.com/teamrig/teamrig/commit/a32f5b356ba0e3b5821f591784cb776df055fcc3))
* **config:** open.overlayKey names the key that draws the task view, Ctrl+] by default (T6118) ([09eaa5f](https://github.com/teamrig/teamrig/commit/09eaa5fda5aac4c2b7b31d7245e60010f9b53787))
* **config:** team.moved records a team moved to another machine (T6037) ([626b173](https://github.com/teamrig/teamrig/commit/626b17332b77435e2bf1f93d27b7a74c4e27cc0b))
* **files:** remove an empty folder, leaving one that holds an entry (T6036) ([a108fa8](https://github.com/teamrig/teamrig/commit/a108fa81693e419f48100ef6f4dc273cd6c7d6da))
* **open:** with open.overlay on, launch starts the AI CLI under teamrig run (T6118) ([ecd30f3](https://github.com/teamrig/teamrig/commit/ecd30f37237dad9aaa278cf4cde603c8ae7a296e))
* **overlay:** read a named overlay key, Ctrl with a letter, \ or ] (T6118) ([ef66492](https://github.com/teamrig/teamrig/commit/ef66492f4b5917636a415c982d0e2d88431408ef))
* **run:** teamrig run opens the task view on the team's overlay key (T6118) ([f04d19e](https://github.com/teamrig/teamrig/commit/f04d19e25efdc961ff3b77004c885f8a1a8c224c))
* **ship:** a merge proven only after a flaky check's re-run names it in its log and on the pull request (T2998) ([59009ee](https://github.com/teamrig/teamrig/commit/59009eecc90d54e0eaaf0ccc7eabecf0b9c51aaa))
* **team-move:** plan and apply an import's undo by its record (T6036) ([a3369dc](https://github.com/teamrig/teamrig/commit/a3369dc1ac3db925b087f3a48f8341099d2c1dad))
* **team-move:** team import --undo takes an import back by its record (T6036) ([2cda108](https://github.com/teamrig/teamrig/commit/2cda1085f60c276d98d7da7977d956f8e74e6c20))

## [0.538.0](https://github.com/teamrig/teamrig/compare/teamrig-v0.537.0...teamrig-v0.538.0) (2026-12-05)


### Features

* **close:** the lead restarts a session whose refresh is ready past its urgent lines and work it can start (T6550) ([9446957](https://github.com/teamrig/teamrig/commit/94469575e69b5054d028a997b4884c0b2b3dd78f))
* **config:** a project folder key accepts a delivery.repos name (T5943) ([daf7e2c](https://github.com/teamrig/teamrig/commit/daf7e2c39d7e6584f3b8deb7f4ae0ec18d1da3a5))
* **delivery:** a detached run's record names its command, so a dead merge is told as a merge (T5419) ([98e07e5](https://github.com/teamrig/teamrig/commit/98e07e512ac0383b36b7009d9a61e36e2502df42))
* **gh:** build the gh child's environment from an allow-list and find gh outside the checkout (T4961) ([bb2b438](https://github.com/teamrig/teamrig/commit/bb2b43827d3606dcd5f4be6f09452e0536a7e89c))
* **jira:** issue sync times the open threads of a Jira place on the response clock (T5799) ([97ee111](https://github.com/teamrig/teamrig/commit/97ee1110b083ff6fedac36322aa604f8b919e6ab))
* **jira:** mark Jira comments for the response clock by account id (T5799) ([51edaaa](https://github.com/teamrig/teamrig/commit/51edaaad432394a0e1af15bd762866cc0af0f5a8))
* **merge:** teamrig merge --detach waits in the host lock's line with no shell held open (T5419) ([9f2abc7](https://github.com/teamrig/teamrig/commit/9f2abc782c99e454d60832ad70ce20e210dcad37))
* **queue:** the dispatcher runs a parked detached merge as well as a queued step (T5419) ([f2a9c7c](https://github.com/teamrig/teamrig/commit/f2a9c7cc43458bca87a5958603ed39b0aa49c0d3))
* **restore:** the user PATH takes back the bin folder it added (T5137) ([ddb5649](https://github.com/teamrig/teamrig/commit/ddb56498f0a00212af1137d99985e00f72b6cf8f))


### Bug Fixes

* **gh:** teamrig gh runs gh and git by absolute path on a built environment (T4961) ([c817b71](https://github.com/teamrig/teamrig/commit/c817b71667cf22d2a95dbd378c6d51d53b7796ef))
* **gh:** the gh child trusts the system's certificate roots alone (T4961) ([232ec62](https://github.com/teamrig/teamrig/commit/232ec62c95a06bcb013d0357293075562b4e7381))
* **kit:** kit uninstall removes the shims and takes the bin folder off the user's PATH (T5137) ([e6edb25](https://github.com/teamrig/teamrig/commit/e6edb2579b0f2b82c88022f499d8d3ce0558d56a))
* **replies:** reminder and GH-LATE lines name the thread, not GitHub (T5799) ([2563b1e](https://github.com/teamrig/teamrig/commit/2563b1e10d6ba86429c8c0580d5ae0fcceee915e))
* **restore:** a session seen last before a clean shutdown ended names the shutdown, not a kill (T1745) ([6b42323](https://github.com/teamrig/teamrig/commit/6b42323efd2351a26e6c281e7513614bae232b4c))

## [0.537.0](https://github.com/teamrig/teamrig/compare/teamrig-v0.536.1...teamrig-v0.537.0) (2026-12-05)


### ⚠ BREAKING CHANGES

* **exec:** once a team updates, every teamrig exec dry-run and exec run is refused until a runtime pin is approved. One-time step: run `teamrig exec node-pin`, then the security reviewer (or the owner) runs `teamrig exec approve P<n>` on the pin it filed.

### Features

* **antigravity:** Antigravity CLI's tool-end text goes with the next prompt reply (T5583) ([016a8f2](https://github.com/teamrig/teamrig/commit/016a8f282016cd06a946870d9516f43f390dd4d2))
* **close:** the lead closes a session whose refresh is ready without the quiet minutes (T6535) ([00a8431](https://github.com/teamrig/teamrig/commit/00a843187d04730cc907a5f5c78e9bf327be14c4))
* **exec:** a request's bare node starts the client's own runtime, never a PATH lookup ([#870](https://github.com/teamrig/teamrig/issues/870)) ([cf38dfa](https://github.com/teamrig/teamrig/commit/cf38dfaf4139512eb0cebe58714fadebea1ebd19))
* **exec:** dry runs and runs start only under the approved runtime pin ([#870](https://github.com/teamrig/teamrig/issues/870)) ([e534cd3](https://github.com/teamrig/teamrig/commit/e534cd325b9707412af38ef172c1b35e60b60653))
* **exec:** the audit log files and reviews runtime pins ([#870](https://github.com/teamrig/teamrig/issues/870)) ([8bc4275](https://github.com/teamrig/teamrig/commit/8bc42757d4646e86319515dd667964eff2c14779))
* **hooks:** a hook bridge may say its tool-end text goes with the next prompt (T5583) ([7558a75](https://github.com/teamrig/teamrig/commit/7558a75618de9988c16dce66a7098d45fff1288e))
* **hooks:** a hook run keeps tool-end text and gives it with the next prompt reply (T5583) ([a3e987e](https://github.com/teamrig/teamrig/commit/a3e987ee6ea866bdd414d0a4eaf44a397d759a29))
* **hooks:** a per-session store carries tool-end text to the next prompt reply (T5583) ([8c52741](https://github.com/teamrig/teamrig/commit/8c52741d5aac892087fd6170c4087689a6133992))
* **hooks:** a prompt reply gives the tool-end text kept for it first, once (T5583) ([2c01876](https://github.com/teamrig/teamrig/commit/2c018760e78b685d5789e581c59bd21e32dc605c))
* **hooks:** the hand trace log moves its records over a week old to the archive ([#1818](https://github.com/teamrig/teamrig/issues/1818)) ([4640437](https://github.com/teamrig/teamrig/commit/4640437f6594883dfd8a2df740714b7e99f7b3f5))
* **hooks:** the service-role guard refuses a session's write of the exec audit log ([#870](https://github.com/teamrig/teamrig/issues/870)) ([49ad4b1](https://github.com/teamrig/teamrig/commit/49ad4b17ea0ab83e4c9d71417e99b37ec7394972))
* **register:** a class past its share now borrows the share others leave by default; focus.allocationPolicy fixed keeps the old hold ([#2769](https://github.com/teamrig/teamrig/issues/2769)) ([cb14282](https://github.com/teamrig/teamrig/commit/cb14282ac08cb31195cfa34a5a1d2fbee5065e30))
* **register:** a task line leaves out each task field at its create value ([#1497](https://github.com/teamrig/teamrig/issues/1497)) ([fbfe00c](https://github.com/teamrig/teamrig/commit/fbfe00c3a88ea271738f73933cfb70e045650d0e))
* **register:** read a layout 6 task line, whose fold fields at a new task's value are left out ([#1497](https://github.com/teamrig/teamrig/issues/1497)) ([6f3eb53](https://github.com/teamrig/teamrig/commit/6f3eb53836bb67f187100de07e9f428377de18b7))
* **rules:** core rules and lead lines ~22% shorter (T2539) ([3a23ab3](https://github.com/teamrig/teamrig/commit/3a23ab35430c0b26bc538dda90685bd0ec1e47d3))
* **ship:** a merge or pr scrubs the pull request text for private data before any GitHub call (T3442) ([9a990af](https://github.com/teamrig/teamrig/commit/9a990afcd5bd2121105fa963fa487743f305ddd1))


### Bug Fixes

* **antigravity:** Antigravity CLI redacts a secret in a tool's result through overwriteResult (T6334) ([02d7a27](https://github.com/teamrig/teamrig/commit/02d7a273b1a9f4cfdfe00033286802a8a9e111a8))
* **exec:** hash the runtime file a bare node starts, and start it from that real path ([728ed40](https://github.com/teamrig/teamrig/commit/728ed404f39af6eaa6afc858fef1dfd44f604ba2))
* **hooks:** the exec log guard also reads a bare audit.jsonl on a line naming an exec folder ([5b40da0](https://github.com/teamrig/teamrig/commit/5b40da09d3948bae865af6bbcd07a1d830732561))
* **inbox:** archive the shown marks a newer one for the same session supersedes ([#2765](https://github.com/teamrig/teamrig/issues/2765)) ([4f5c01e](https://github.com/teamrig/teamrig/commit/4f5c01e0668937c8bc08ca138585d2d8e8d7b873))
* **refresh:** a Stop hook in a forked worker outside the tab arms no restart ([caffc26](https://github.com/teamrig/teamrig/commit/caffc26fae28dcdb36791425bc97176c27fd78fa))
* **refresh:** armFromTab keeps no forked-worker check: the wake check runs it only for the tab's own session ([864a925](https://github.com/teamrig/teamrig/commit/864a925ebd3a4438300aa3186fbdf0642159c399))
* **team-move:** a team import checks its staging path for a link before it makes the folder (T6031) ([571984d](https://github.com/teamrig/teamrig/commit/571984d7e36aabb52c451065309552ab9ccaa4ba))
* **team-move:** a team import refuses a staged team folder holding anything it did not write (T6031) ([1edc315](https://github.com/teamrig/teamrig/commit/1edc3151652b71b4d8f4d52960c42edf2e452390))
* **wake:** an idle tab's look submits the lines the hand still holds ([#2768](https://github.com/teamrig/teamrig/issues/2768)) ([93d17f7](https://github.com/teamrig/teamrig/commit/93d17f7a6a202531c3a3814b9e6ff6aaa646e80f))
* **wake:** hand a busy tab's asked lines to its next tool call from the mod ([#2768](https://github.com/teamrig/teamrig/issues/2768)) ([7a984be](https://github.com/teamrig/teamrig/commit/7a984bec78fc90969ee6ad31532924de39ab822c))

## [0.536.1](https://github.com/teamrig/teamrig/compare/teamrig-v0.536.0...teamrig-v0.536.1) (2026-12-04)


### Bug Fixes

* **inbox:** a no-ask line keeps its wake for a verdict, an audit order or a wait on it (T6499) ([4598139](https://github.com/teamrig/teamrig/commit/459813982e707c49adab6f26c41c7b4ce07f895b))
* **ship:** the catch-up compares own diffs of the stored bytes, never a textconv's text (T3358) ([2993722](https://github.com/teamrig/teamrig/commit/2993722432ea0d1f11171c493226f42712c175b9))

## [0.536.0](https://github.com/teamrig/teamrig/compare/teamrig-v0.535.0...teamrig-v0.536.0) (2026-12-04)


### Features

* **issues:** the status push takes its own assignee off an issue whose task lets it go (T4578) ([248fc91](https://github.com/teamrig/teamrig/commit/248fc913372d5cb460986b6ea451f1cd70a2d2ce))


### Bug Fixes

* **budget:** a home's stop is its part of what the week has left, so a part set mid-week paces right (T6520) ([3adb618](https://github.com/teamrig/teamrig/commit/3adb618bb413db0d96d07034fcfc303d2f1388b0))

## [0.535.0](https://github.com/teamrig/teamrig/compare/teamrig-v0.534.0...teamrig-v0.535.0) (2026-12-04)


### Features

* **hooks:** the install guard keeps the overlay's packages in the kit home from sessions (T6118) ([0e0b07c](https://github.com/teamrig/teamrig/commit/0e0b07c73245d422bb1d50d56e65b6e0bff59d64))
* **overlay:** a folder runner that starts a program in a folder of its own, no shell, for the overlay install (T6118) ([7a8a46d](https://github.com/teamrig/teamrig/commit/7a8a46d555c556f5a4dfc7c21704c8e8bf5c3a1e))
* **overlay:** find the npm that ships beside the running Node.js, started with node and no shell (T6118) ([68bc662](https://github.com/teamrig/teamrig/commit/68bc6621004a01a3c84f1f1095d9af19c1462c2f))
* **overlay:** install the pinned overlay packages through a staging folder, checked before it is moved into place (T6118) ([280afbe](https://github.com/teamrig/teamrig/commit/280afbe6bccbf70a8129ebea3ac6a6eced2133e6))
* **overlay:** teamrig overlay install previews, or with --yes installs, the task view's pinned packages (T6118) ([c5f1041](https://github.com/teamrig/teamrig/commit/c5f10415a812dda1f6218b37f78d5ae25bcbea8e))
* **overlay:** teamrig run loads the overlay's packages from their install folder once its record matches the pins (T6118) ([c44ab2a](https://github.com/teamrig/teamrig/commit/c44ab2a6f52841020b30c83aad24d98dce645ae2))
* **overlay:** the overlay packages' lock, three exact pins with the checked integrity hashes (T6118) ([a00335a](https://github.com/teamrig/teamrig/commit/a00335abfeb03d12501389c45210695b3bbbb6cb))


### Bug Fixes

* **overlay:** an install removes only staging folders older than any live install (T6118) ([b9011b2](https://github.com/teamrig/teamrig/commit/b9011b2fc1bb327ce85dc6bd2c717e1092810317))
* **overlay:** the folder runner clears its stop timer when a program cannot start (T6118) ([1421569](https://github.com/teamrig/teamrig/commit/1421569302fc59a2fbca0e882080152be92bb925))

## [0.534.0](https://github.com/teamrig/teamrig/compare/teamrig-v0.533.0...teamrig-v0.534.0) (2026-12-04)


### Features

* **codex:** a workspace-write start passes no sandbox pin the person's own config.toml holds (T6512) ([208134e](https://github.com/teamrig/teamrig/commit/208134ef4ed5b85e0ceab47cbb51d947bf9f1365))
* **config:** register.similarThreshold, the score at which an active task is like a new one (T4601) ([6d0f2c9](https://github.com/teamrig/teamrig/commit/6d0f2c9cf8c514442bcd0d3c4f1f4fcbd6de04da))
* **interface:** teamrig read serves the owed replies as a replies document, interface 1.19 (T6504) ([1e8950e](https://github.com/teamrig/teamrig/commit/1e8950ece6e34f140b584c4b91408d9fa8287a13))
* **open:** a session start can take its workspace-write pins from the person's own host config (T6512) ([282f480](https://github.com/teamrig/teamrig/commit/282f480c0317da669e7b6b57df3b5e5496c4435a))
* **register:** teamrig add prints the active tasks most like the new one, and --dry-run (T4601) ([66dee85](https://github.com/teamrig/teamrig/commit/66dee85b4faa2fe90c348867f3ed71ba0a56472a))
* **sync:** a replies file's read says which file it read and what it left out (T6504) ([1ace9b3](https://github.com/teamrig/teamrig/commit/1ace9b3a6daf64509bc3bbf8ba05f856180016e5))


### Bug Fixes

* **register:** a new task's description may be absent under exact optional types (T4601) ([b050e4c](https://github.com/teamrig/teamrig/commit/b050e4c987c9a88bd5da3b27638398f2b85c209b))
* **ship:** a chunk body that ends in its own Claude co-author trailers gets only the stamp, in that block (T2181) ([8124aff](https://github.com/teamrig/teamrig/commit/8124aff556d59ee857fcc89f4d7b31eab2194724))

## [0.533.0](https://github.com/teamrig/teamrig/compare/teamrig-v0.532.1...teamrig-v0.533.0) (2026-12-04)


### Features

* **open:** teamrig open --fresh starts a new session, never a resume, out of its last one's host modes (T6420) ([973240e](https://github.com/teamrig/teamrig/commit/973240e45536d0156c99e79ec10ae0c7fe68817a))

## [0.532.1](https://github.com/teamrig/teamrig/compare/teamrig-v0.532.0...teamrig-v0.532.1) (2026-12-03)


### Bug Fixes

* look for a hand-opened tab's team only when its entry is written with none ([#820](https://github.com/teamrig/teamrig/issues/820)) ([49c4eb3](https://github.com/teamrig/teamrig/commit/49c4eb38382c928a45494677f9e87199331a3e00))
* **push-guard:** read pushd -n, stack rotations and named stacks as the shell does ([#1469](https://github.com/teamrig/teamrig/issues/1469)) ([7c38c29](https://github.com/teamrig/teamrig/commit/7c38c29b92e4d94e6e6e5bf998e4d6b6b8913357))
* **restore:** a hand-opened tab's found session names its log lines and page, not its restore entry ([0f6f657](https://github.com/teamrig/teamrig/commit/0f6f6577f96692715950900d37bf6a018afbffac))
* **restore:** a tab opened by hand records its team and session as its title finds them ([#820](https://github.com/teamrig/teamrig/issues/820)) ([b4f93a6](https://github.com/teamrig/teamrig/commit/b4f93a66eccfa394777d5ceda8b922b6866723ce))
* **secret-guard:** a git grep of the repository for a credential name reads no store ([#1469](https://github.com/teamrig/teamrig/issues/1469)) ([81436fc](https://github.com/teamrig/teamrig/commit/81436fc23fbcff032af441a4f62a84e656e4e2ff))
* **secret-guard:** the repository-search exception allow-lists git's options and takes no environment ([#1469](https://github.com/teamrig/teamrig/issues/1469)) ([78cda53](https://github.com/teamrig/teamrig/commit/78cda53ae8f03557397b0dfa0e8dde89469b16ec))
* **secret-guard:** the repository-search exception allow-lists grep's options spelled in full ([#1469](https://github.com/teamrig/teamrig/issues/1469)) ([542cda6](https://github.com/teamrig/teamrig/commit/542cda638f72f32bce0521561812dff5e7f1dcad))
* **secret-guard:** the repository-search exception holds only on a line that moves no folder ([#1469](https://github.com/teamrig/teamrig/issues/1469)) ([4d5cc62](https://github.com/teamrig/teamrig/commit/4d5cc62f14fd8a9f32fdfb376d93709648ce3e85))
* **secret-guard:** the repository-search exception holds only where the line starts, in a git work tree ([#1469](https://github.com/teamrig/teamrig/issues/1469)) ([d4b386a](https://github.com/teamrig/teamrig/commit/d4b386a93e6831c402e91adb9c73daa4fe9f1d7a))
* **secret-guard:** the repository-search exception takes no -C and no word the shell expands ([#1469](https://github.com/teamrig/teamrig/issues/1469)) ([7a7a701](https://github.com/teamrig/teamrig/commit/7a7a70107e4ec9c32754c5abb34896de3ba814cd))
* **secret-guard:** the repository-search exception takes no unquoted glob in a bash word ([#1469](https://github.com/teamrig/teamrig/issues/1469)) ([3e6063f](https://github.com/teamrig/teamrig/commit/3e6063f1c43185dc15fda9481573288602f67760))
* **secret-guard:** the work-tree check runs git through the kit's git runner ([#1469](https://github.com/teamrig/teamrig/issues/1469)) ([9b865b8](https://github.com/teamrig/teamrig/commit/9b865b86c8c44449abe704add6d5a170bfdcdc4d))

## [0.532.0](https://github.com/teamrig/teamrig/compare/teamrig-v0.531.0...teamrig-v0.532.0) (2026-12-03)


### Features

* **codex:** a Codex CLI start passes no effort the person's own Codex config already gives, so codex queue still reaches its tab (T6195) ([cc641c2](https://github.com/teamrig/teamrig/commit/cc641c2bcb54288eed1f2027a246aa5d1a6793e4))
* **codex:** the declaration names Codex's refresh in place of the in-tab rows it cannot serve (T6195) ([b6f5f3d](https://github.com/teamrig/teamrig/commit/b6f5f3d2b0c4be43aa61712f1dcb9c394885cf54))
* **codex:** the declaration says codex queue wakes a Codex tab in part, naming the starts it cannot reach (T6195) ([5d2aa3a](https://github.com/teamrig/teamrig/commit/5d2aa3aa0f6ab9e0df625ab494cf60f80c3c5d36))
* **open:** open and restore resume pass no effort the host's config already gives the session (T6195) ([94fd3c3](https://github.com/teamrig/teamrig/commit/94fd3c34559fce10b2e3cb3c141a3e764cdfa76d))
* **overlay:** draw the task view as a framed box over the right of the screen, register text made printable (T6118) ([1fe13e6](https://github.com/teamrig/teamrig/commit/1fe13e62fcb7a9d20320125134f32bece91424e9))
* **overlay:** draw the version band first in the task view, U and D acting on it while the view shows (T6118) ([0667406](https://github.com/teamrig/teamrig/commit/06674068285bf2b63768a2c6cd59f9b752de1053))
* **overlay:** teamrig run starts an AI CLI with the task view one key away (T6118) ([4242c91](https://github.com/teamrig/teamrig/commit/4242c91bef1372ed5c6d92468c7d7beafd54fb55))
* **overlay:** the overlay key draws the task view over the screen, Esc or the key again draws the screen back from the model (T6118) ([5fd83cc](https://github.com/teamrig/teamrig/commit/5fd83ccc1f63726066795e30f801cfbe779b1e80))
* **overlay:** the task view reads the session's tasks from the register at each open, a notice when it cannot (T6118) ([db77e30](https://github.com/teamrig/teamrig/commit/db77e30e7207dd49027f39e08de5252c42bb14a8))
* **overlay:** the task view's sections, read from the register as the start note reads it (T6118) ([719738f](https://github.com/teamrig/teamrig/commit/719738fc4e19e3a85759b8a80f23d68b965e367c))
* **overlay:** the version band's notice source and its Update and Dismiss keys (T6118) ([5b26a2a](https://github.com/teamrig/teamrig/commit/5b26a2a798d7ed22ec47797694654b5c04f6b478))
* **plugin-api:** a session launcher may name the config files that already give a session its effort, on plugin API 2.2.0 (T6195) ([08b8767](https://github.com/teamrig/teamrig/commit/08b8767cce46f01a3bced867654805d875496f23))


### Bug Fixes

* **overlay:** the band's comment names no AI CLI, holding the tool-names boundary (T6118) ([072e5c3](https://github.com/teamrig/teamrig/commit/072e5c3774506c5b99059f667e07a186f7bc8dc4))
* **overlay:** the not-installed packages source is a named function with its spec, holding node-main's coverage (T6118) ([b3f6635](https://github.com/teamrig/teamrig/commit/b3f66356d77c6e5902640fbea9bc53b3c4c1d08f))
* **overlay:** the overlay key is Ctrl+], taken only outside escape sequences, terminal replies and bracketed paste (T6118) ([35cce94](https://github.com/teamrig/teamrig/commit/35cce94581215917bb9b1a2eb65c23d0c556a6d6))

## [0.531.0](https://github.com/teamrig/teamrig/compare/teamrig-v0.530.0...teamrig-v0.531.0) (2026-12-03)


### Features

* **config:** replies.activeTargetHours, activeDays and contributors for an active contributor's clock (T5798) ([79ebea3](https://github.com/teamrig/teamrig/commit/79ebea3d85e252604adb0976d4a161eb0495200a))
* **hosts:** each host declares the process that starts its hooks, on plugin API 2.1.0 (T6195) ([6b17c11](https://github.com/teamrig/teamrig/commit/6b17c11996b0e138994934f32be4751bb0486213))
* **release:** quiet windows in channels.json hold every preview release merge (T6268) ([d26afc1](https://github.com/teamrig/teamrig/commit/d26afc12f3ed16eb3033f1182c2b1f491f320d82))
* **sync:** an active contributor's wait runs on a 6 h clock whose reminder wakes (T5798) ([ccbb1a1](https://github.com/teamrig/teamrig/commit/ccbb1a1f039edafeab20f613b29ce319835c01af))


### Bug Fixes

* **codex-cli:** the rules reader reads triple-quoted and raw Starlark strings (T6297) ([e361a65](https://github.com/teamrig/teamrig/commit/e361a65aa03c91cbde0d9a6916fd011e9c47cf3a))
* **doctor:** read each settings file once when the project folder is the home folder (T6356) ([8987697](https://github.com/teamrig/teamrig/commit/8987697e791514a0b5aa6c3dce231d9cf613b8e6))
* **hooks:** record the host program above a hook's shell as the session's process (T6195) ([3c057c3](https://github.com/teamrig/teamrig/commit/3c057c306318fd422f0c044a3b8173d2702f18a8))

## [0.530.0](https://github.com/teamrig/teamrig/compare/teamrig-v0.529.0...teamrig-v0.530.0) (2026-12-03)


### Features

* **hosts:** Codex CLI finds its rollout files by thread id and by the folder a session ran in (T6195) ([cc07da2](https://github.com/teamrig/teamrig/commit/cc07da20d1340c8416a9c886b2129fbd192d6b47))
* **hosts:** the Codex CLI adapter wires its rollout files, so resume and the meter find a session's rollout (T6195) ([a7a1e08](https://github.com/teamrig/teamrig/commit/a7a1e0805c1be79b39868faad6375a344d475cbd))
* **interface:** the tasks document serves a security card's verdict (T6300) ([bd3ae7a](https://github.com/teamrig/teamrig/commit/bd3ae7a4e795c9f31439c95b298829a5874c0aa4))
* **skills:** a design issue proposes its delivery plan, risks per milestone, pitfalls and performance (T6151) ([c698461](https://github.com/teamrig/teamrig/commit/c698461ca5154561ac137c1df43b04a4429b64f6))
* **skills:** a regression-check skill lists who a change can break, with a test or reason each (T6325) ([dd25716](https://github.com/teamrig/teamrig/commit/dd25716f630323ba1a90d631c168b1bd40bf5fed))


### Bug Fixes

* **cli:** a write a declared sandbox refused names the sandbox and the setup line (T6110) ([58e464f](https://github.com/teamrig/teamrig/commit/58e464f689a4aae51b8f3e22718492fd28d5a8a4))
* **hand-step:** read no one-word inline code span in a .md as a run ([#2587](https://github.com/teamrig/teamrig/issues/2587)) ([bfb0f1f](https://github.com/teamrig/teamrig/commit/bfb0f1fe0b47554c4504e8d0eafb54e286a7891d))
* **hooks:** skip only a code span of one plain name ([b04b43a](https://github.com/teamrig/teamrig/commit/b04b43abdeaee6dddea3acda95ffcdcb1ad3b59e)), closes [#2587](https://github.com/teamrig/teamrig/issues/2587)
* **hooks:** the prompt hook answers when its inbox lines cannot be recorded as shown (T6110) ([1865a98](https://github.com/teamrig/teamrig/commit/1865a98363c70694aaba7bd5866ef3e8398ae59b))
* **secret-guard:** judge what a bracket of an edited expansion holds ([54da219](https://github.com/teamrig/teamrig/commit/54da219fdac8990911f3fc2255ca91e5bbb141e9)), closes [#2591](https://github.com/teamrig/teamrig/issues/2591)
* **secret-guard:** pass an edited parameter expansion with a plain operand ([#2591](https://github.com/teamrig/teamrig/issues/2591)) ([45012c0](https://github.com/teamrig/teamrig/commit/45012c0fbfaa6b32b1e1eda45965a8bee7aee4d7))
* **secrets:** a lower-case name under a password or secret key says it names a secret ([68302cf](https://github.com/teamrig/teamrig/commit/68302cfd2d6e66076e883f7bfa96503aacb2de30))
* **secrets:** the write-time guard knows secret, private, signing and encryption key names and passphrase ([e81eec0](https://github.com/teamrig/teamrig/commit/e81eec0082765b7539e3b8cdfcd3ca35357c4b15))
* **tabs:** an automatic compaction that starts on an empty prompt ends as the tab was ([#1065](https://github.com/teamrig/teamrig/issues/1065)) ([58cc0ac](https://github.com/teamrig/teamrig/commit/58cc0aca92d16f420393557ec2ffcca090cd36f4))

## [0.529.0](https://github.com/teamrig/teamrig/compare/teamrig-v0.528.0...teamrig-v0.529.0) (2026-12-03)


### Features

* **ci:** count the terminal words in core so they can only fall (T6335) ([e081cc2](https://github.com/teamrig/teamrig/commit/e081cc24accadc8925bde30108fe7794314f83cc))
* **ci:** leave the macOS leg out of a pull request push that only rebased (T6369) ([1151f6b](https://github.com/teamrig/teamrig/commit/1151f6bb044442abe814be98490505aab9a7e7b5))
* **ci:** tell a pull request push that only rebased commits whose macOS leg passed (T6369) ([4b2618d](https://github.com/teamrig/teamrig/commit/4b2618de5c2759346b8c76cbeaca0328effaa811))
* **cli:** update --decided takes --answers &lt;leader&gt;|owner (T4325) ([9db7e50](https://github.com/teamrig/teamrig/commit/9db7e50d3dc1049009dda1b1262dd020be4960f2))
* **codex-cli:** add the team's task and handover folders as write roots (T5989) ([4e1ce13](https://github.com/teamrig/teamrig/commit/4e1ce137f1aabc9f8f68607ac3ef1140955d9320))
* **codex-cli:** the secret deny check reads every Codex config layer's rules folder: system, Codex home, each trusted project .codex (T6173) ([4c87268](https://github.com/teamrig/teamrig/commit/4c872681e5d9f7d4413fe1d5a5a3ce916dced980))
* **doctor:** one unreadable rules file on Codex CLI leaves every secret deny line missing (T6173) ([e02932c](https://github.com/teamrig/teamrig/commit/e02932cd123012860efa02d016e68371a49dc1fd))
* **doctor:** the secret deny check names a rules file the AI CLI could not read while every line is held (T6173) ([9c07b09](https://github.com/teamrig/teamrig/commit/9c07b0979def9e5300d9029cf4565690777e3d1c))
* **doctor:** the secret deny check reads each AI CLI's deny rules through its port (T6173) ([2c53340](https://github.com/teamrig/teamrig/commit/2c533401b66b4513b531c1e396583bf931234ef6))
* **interface:** serve decided.of and decidedOf, interface 1.17 (T4325) ([274ec55](https://github.com/teamrig/teamrig/commit/274ec55645dfe02e4ff44080b2202d8946faaada))
* **open:** a session start names the team folders its own edits need (T5989) ([18dfb7e](https://github.com/teamrig/teamrig/commit/18dfb7eaccb8c22c38d02a740a3388b9b75ce2ae))
* **overlay:** a pseudo-terminal adapter over a loaded node-pty module, checked before use (T6118) ([149fb1a](https://github.com/teamrig/teamrig/commit/149fb1a915760ea0a24ddbe89ee1c8b6a5b6010d))
* **overlay:** a pseudo-terminal port and the pass-through that joins it to the person's terminal (T6118) ([9105742](https://github.com/teamrig/teamrig/commit/910574254799043706b53fbed3893f8ca417138c))
* **overlay:** a screen model over a loaded @xterm/headless module, redrawn from its buffer cells (T6118) ([eab5e64](https://github.com/teamrig/teamrig/commit/eab5e64e9898afd7541af43cf6c2fb481203ba3f))
* **overlay:** load node-pty and @xterm/headless from their install folder, falling back to the window when either is missing (T6118) ([c307c27](https://github.com/teamrig/teamrig/commit/c307c27e619931100352c4a5a9a5fee98f31c387))
* **overlay:** the person's terminal over Node's stdin and stdout (T6118) ([0d0e6c1](https://github.com/teamrig/teamrig/commit/0d0e6c12d4ae2aa0a8c93b43428d73e7a23ee7ad))
* **overlay:** the screen model port, what the AI CLI drew as a headless terminal holds it (T6118) ([c194a68](https://github.com/teamrig/teamrig/commit/c194a688731d6048a0ce14a7b85f5bf3b03c6b1c))
* **permissions:** teamrig replies joins the read route (T6272) ([f79a4f7](https://github.com/teamrig/teamrig/commit/f79a4f75d19536bed765e75a816fbb463858712a))
* **permissions:** the host permissions port names where its deny rules sit and how one reads (T6173) ([53f13e2](https://github.com/teamrig/teamrig/commit/53f13e25dc32c8b42f5963f4e2defc9d65b9dac3))
* **plugin-api:** a terminal's place may name its window class (T6335) ([74e218f](https://github.com/teamrig/teamrig/commit/74e218fb9ff106924b8e7bfee7b125bde31e3da0))
* **plugin-api:** every shipped host builds an install route, a plugin port or a userHooks port (T5638) ([091e2e6](https://github.com/teamrig/teamrig/commit/091e2e6d086a85b107edffc5f9d5982ae49e8c13))
* **register:** a leader answers a task's wait on its own decision with update --decided (T4325) ([6be50f2](https://github.com/teamrig/teamrig/commit/6be50f2b8da1556c9f4940b35ddfbb3d7d7f86ce))
* **register:** every reader tells a leader's decision from the owner's (T4325) ([b8e2a36](https://github.com/teamrig/teamrig/commit/b8e2a36d9e37258b7e5a8b581dc0b7592ec46add))
* **terminals:** a terminal may declare its place: label, inside, platforms, defaultOn, beside (T6335) ([6cc80a1](https://github.com/teamrig/teamrig/commit/6cc80a1dc4c8c4a5e722f33b3e16fd7184134894))
* **terminals:** core derives auto order, beside and labels from the declarations (T6335) ([76d701f](https://github.com/teamrig/teamrig/commit/76d701f7e53cc3f60259194b3eb011deb0967aa4))
* **terminals:** iTerm2 declares its place, never auto's own pick (T6335) ([331a24d](https://github.com/teamrig/teamrig/commit/331a24dd2f2201506ee2b586fa35b7eb25998e5c))


### Bug Fixes

* **budget:** the week's stop line names the use it read, not the status line's whole percent (T6258) ([0644345](https://github.com/teamrig/teamrig/commit/0644345012a0cf1d1783e72a30ef5899ac1ab85c))
* **budget:** the week's stop reads the use inside the status line's whole percent (T6258) ([92888a1](https://github.com/teamrig/teamrig/commit/92888a14fa2ee40a88ba4efb59bf2e984553f85d))
* **ci:** a rebase skips macOS only with exact diffs, no merge and an Actions check run (T6369) ([add5d83](https://github.com/teamrig/teamrig/commit/add5d83bd65f9f4400654695d4bc94b9c884ca2b))
* **ci:** change kind logs the macOS call only for a code change, whose runners include macOS (T6369) ([c522ab7](https://github.com/teamrig/teamrig/commit/c522ab77266726df1f2ee0ff55a17a1e90703324))
* **config:** name the version move when no migration step changed a key ([#2585](https://github.com/teamrig/teamrig/issues/2585)) ([19758a6](https://github.com/teamrig/teamrig/commit/19758a6dd025238f7ad3bb062ca35d3480ea7779))
* **hosts:** kit uninstall takes out only the Codex CLI lines that run this kit home's launcher (T6321) ([5a2c355](https://github.com/teamrig/teamrig/commit/5a2c3551c06890a9ce268bd56d9702e5baac4098))
* **kit:** kit uninstall names the launcher a hooks file it leaves holds no line of (T6321) ([c45d52d](https://github.com/teamrig/teamrig/commit/c45d52deb20faa8b616d895045245f881d07db68))
* **open:** a session start grants the team's task folder only, never the handover folder (T5989) ([22986ee](https://github.com/teamrig/teamrig/commit/22986eefcfeef2e0a0bc4211d034b981ca67f9c6))
* **push-guard:** a branch or push-target read git gives no answer to asks, never reads as no upstream (T3384) ([d6ca9d9](https://github.com/teamrig/teamrig/commit/d6ca9d95df5d42482f36756f8a670c2e77277ab2))
* **queue:** a dispatcher of an older teamrig hands its folder to one of the parker's teamrig (T4642) ([54ce7da](https://github.com/teamrig/teamrig/commit/54ce7da8c7308283eea0018f705eadb92a630ca6))
* **queue:** a learned need reads only peaks of the step's own tree (T4291) ([3716356](https://github.com/teamrig/teamrig/commit/37163566a89eca0938b800e4f6fe393c03497ee7))
* **queue:** a queued step's memory watch roots at its own process, not the dispatcher's (T4291) ([21687de](https://github.com/teamrig/teamrig/commit/21687de59123e7b950d161545a3b0977e3653786))
* **release:** the gate says when the release clock held a release, and release-slot says how long to wait for the next slot (T6178) ([173fbf1](https://github.com/teamrig/teamrig/commit/173fbf1f0fe14c3ea37077ceb185e98129287e40))
* **roles:** ROLE-MISSING and hire's held-role refusal name only a command that works (T6342) ([385e0d5](https://github.com/teamrig/teamrig/commit/385e0d5fcc79c0951f7d43b2577ef541e7efd426))
* **ship:** a merge's check wait reuses the jobs of a run GitHub has not changed (T6376) ([3720ba0](https://github.com/teamrig/teamrig/commit/3720ba07c81352a7fb3a87f409d0d0a15c054fae))
* **ship:** read a head's runs from its check suites when the run list shows none (T6400) ([e33ac66](https://github.com/teamrig/teamrig/commit/e33ac661c0e7bc817eb294aebc21012f6cf26d0f))
* **ship:** refuse a head GitHub started no CI for in 10 min, saying how to restart it (T6400) ([7c22025](https://github.com/teamrig/teamrig/commit/7c22025beda90ae9bd0a55206a697193b76d9952))


### Performance Improvements

* **ship:** a merge polls its checks every 60 s by default, not 30 (T6376) ([ef70273](https://github.com/teamrig/teamrig/commit/ef702732f6cfc6e4bd9d3d6c3749e20f6aaa8d5d))

## [0.528.0](https://github.com/teamrig/teamrig/compare/teamrig-v0.527.0...teamrig-v0.528.0) (2026-12-02)


### Features

* **credentials:** find Windows PowerShell by its absolute path for a store write from stdin (T5921) ([00f3989](https://github.com/teamrig/teamrig/commit/00f39894c4f7d2a6191c92f1b412860e8385ab7b))
* **credentials:** write a Jira OAuth sign-in to the store from stdin and read it back (T5921) ([432de9c](https://github.com/teamrig/teamrig/commit/432de9ca1bc74dadf56c8d0bfe6538c4a8b04021))
* **hosts:** a host port names the mode variables a session resumes only in (T6048) ([57570ac](https://github.com/teamrig/teamrig/commit/57570ac8ddd96f78c49c8967cbeeea9faae6b8ae))
* **replies:** a wait assigned to a session reminds that session, and the assignment ends with the wait (T5797) ([d1ac0b7](https://github.com/teamrig/teamrig/commit/d1ac0b75528d7870a1e42d17a951620d6bbc8e77))
* **replies:** check tells the lead once per area label the area map does not route (T5797) ([de039fb](https://github.com/teamrig/teamrig/commit/de039fb826aab3768faf8e60d326d954e9c99c1d))
* **replies:** teamrig replies lists the owed replies, and replies assign routes a wait to a session (T5797) ([3c0a748](https://github.com/teamrig/teamrig/commit/3c0a74846eab64f0f04d681ecca4fb36e65bb2f1))
* **replies:** the owed replies as rows by answerer and due time, an assignment, and the start line's text (T5797) ([f6a6f81](https://github.com/teamrig/teamrig/commit/f6a6f8147d4a5c9447f97b95f917db982e5bf87d))
* **replies:** the start and the start note say in one line which replies the session owes (T5797) ([5ee0bdc](https://github.com/teamrig/teamrig/commit/5ee0bdce6951218640d1f2365a72691440738f3b))
* **restore:** a restore entry keeps the host modes its session ran in (T6048) ([897b29a](https://github.com/teamrig/teamrig/commit/897b29aea57511f9f911326699c38d4187daa802))
* **secret-guard:** the redactor takes a tool's answer as an object, a list or a text (T6252) ([5b6fb90](https://github.com/teamrig/teamrig/commit/5b6fb903c1903cd2c9dadac2b1c30bf4a0b8e3f8))
* **sessions:** a session's record keeps the host modes it runs in (T6048) ([d364176](https://github.com/teamrig/teamrig/commit/d3641767abff0a4b4c77167ae7774cb11c155765))
* **terminals:** open a session as a tab of iTerm2's current window ([3eb871b](https://github.com/teamrig/teamrig/commit/3eb871b616d6b111a2701f23e161b2591d3f7477))


### Bug Fixes

* **git:** core queries ask git once more when it stalled (T2108) ([896c391](https://github.com/teamrig/teamrig/commit/896c391227acbb9efd6d6c462220bc1804a30ed9))
* **hosts:** Claude Code replaces a secret in an MCP tool's list or text answer (T6252) ([9220ea2](https://github.com/teamrig/teamrig/commit/9220ea2adaefea5fb4db1a1c421bcc888f7ed030))
* **open:** teamrig restore and open resume a session in the host modes it ran in (T6048) ([dddb426](https://github.com/teamrig/teamrig/commit/dddb42686a7915e778f69a873fad4f7f399c6374))
* **permissions:** teamrig replies stays judged by a prompt until the security reviewer reads it as a route (T5797) ([fe09e91](https://github.com/teamrig/teamrig/commit/fe09e91348dfad1c505c87a5fa38d63f89d497e0))
* **replies:** replies assign is a leader's call: the lead moves any wait, a sub-lead only among the sessions it leads (T5797) ([73db06a](https://github.com/teamrig/teamrig/commit/73db06a8c5bf65d1455cfec9b87ca9e6477248be))

## [0.527.0](https://github.com/teamrig/teamrig/compare/teamrig-v0.526.0...teamrig-v0.527.0) (2026-12-02)


### Features

* **inbox:** a --wake now line that asks nothing of its receiver posts with no wake (T2538) ([8926fbd](https://github.com/teamrig/teamrig/commit/8926fbd997216d5c4b41c416b3f8a0f83541f69c))
* **issues:** an open or in-progress task's issue shows in review while an open pull request closes it (T3171) ([9ba4673](https://github.com/teamrig/teamrig/commit/9ba4673d82ab8998b2e1ca0b84ce0b37a4e0d289))
* **wake:** the keep-working hook pushes a session no second time within the hour (T2538) ([27708b4](https://github.com/teamrig/teamrig/commit/27708b41b24865452bf6a7409f23422a2c688600))


### Bug Fixes

* **antigravity:** setup hooks keeps a person's enabled false on the teamrig group and says the guards are off (T5642) ([06b36f1](https://github.com/teamrig/teamrig/commit/06b36f176aa0d2b560955c4567beecb91393d0ee))

## [0.526.0](https://github.com/teamrig/teamrig/compare/teamrig-v0.525.0...teamrig-v0.526.0) (2026-12-02)


### Features

* **antigravity-cli:** rewrite the MCP tool matcher in agy's single-underscore names (T6171) ([76cf989](https://github.com/teamrig/teamrig/commit/76cf989eed240368eb1088cf1eebbe6d23ed00f7))
* **antigravity:** Antigravity CLI's models: names it takes, the lead's default and the switch steps (T6243) ([998a027](https://github.com/teamrig/teamrig/commit/998a0279010ef2ec1af3b8782c01f48a13e83835))
* **antigravity:** the steps an Antigravity CLI person types (T6243) ([c1f7cdc](https://github.com/teamrig/teamrig/commit/c1f7cdc73675f980d0e97e0c296adaa78ef4ae44))
* **antigravity:** wire Antigravity CLI's models and steps; sessions.open and sessions.resume turn partial (T6243) ([bd6a6ab](https://github.com/teamrig/teamrig/commit/bd6a6abab524a4e558467ad1eda897bb47638fbe))
* **check:** HOST-CHANGED names a terminal host whose files no longer match its pin ([#2282](https://github.com/teamrig/teamrig/issues/2282)) ([74b3d62](https://github.com/teamrig/teamrig/commit/74b3d62257704820d1f35669e79da99176665956))
* **config:** terminalHosts pins the outside terminal hosts, owner-gated ([#2282](https://github.com/teamrig/teamrig/issues/2282)) ([7a38a14](https://github.com/teamrig/teamrig/commit/7a38a1492dfec1cc78af202f0ec06d07f0fec8b3))
* **hooks:** route allow names the condition a near-miss ship or merge failed ([#1468](https://github.com/teamrig/teamrig/issues/1468)) ([de11149](https://github.com/teamrig/teamrig/commit/de1114956773a134f206b6ae4fdfe3b894f4e749))
* **skills:** a close-bug skill closes a bug only once a test covers it and its repro no longer shows (T6155) ([cb32482](https://github.com/teamrig/teamrig/commit/cb3248225eec2198fe45e3f3b9e0bd719f8c8a2f)), closes [#2812](https://github.com/teamrig/teamrig/issues/2812)
* **terminals:** a bundle's private copy holds its listed files and no other ([#2282](https://github.com/teamrig/teamrig/issues/2282)) ([ea8009f](https://github.com/teamrig/teamrig/commit/ea8009f905d9ad3232dac518cd1cfc3cc7a83e92))
* **terminals:** a host bundle runs as the bytes checked against its pinned manifest ([#2282](https://github.com/teamrig/teamrig/issues/2282)) ([11c5dab](https://github.com/teamrig/teamrig/commit/11c5dab3a6de724c38d76ea4d7a157a7b173426b))
* **terminals:** the manifest of a host of more files, read and checked ([#2282](https://github.com/teamrig/teamrig/issues/2282)) ([587251f](https://github.com/teamrig/teamrig/commit/587251f7fa30523b549893d9e86baa7380a81c73))


### Bug Fixes

* **github:** compare the label file path word for word, never build it into a pattern (T4097) ([9ac436b](https://github.com/teamrig/teamrig/commit/9ac436bc7276877fb4510b01d00eac56052ac406))
* **hooks:** secret-redact scans every MCP tool's result too (T6171) ([30d403b](https://github.com/teamrig/teamrig/commit/30d403b4a5db54ee797a975a97e8ab9628906e25))
* **terminals:** a stage looks again when Windows answers a folder busy ([#2282](https://github.com/teamrig/teamrig/issues/2282)) ([55c5509](https://github.com/teamrig/teamrig/commit/55c5509f5b33bd773c83c5beb68606c7c59a1b5a))

## [0.525.0](https://github.com/teamrig/teamrig/compare/teamrig-v0.524.0...teamrig-v0.525.0) (2026-12-02)


### Features

* **antigravity:** setup skills puts teamrig's skills in an Antigravity plugin folder of its own (T5584) ([f07e783](https://github.com/teamrig/teamrig/commit/f07e78330063e7614709ac62a872054c2a77cf31))
* **codex-cli:** matchers naming AskUserQuestion also match request_user_input (T5585) ([18d30eb](https://github.com/teamrig/teamrig/commit/18d30ebf08fcd69eff7ca49d60222c95b115eb92))
* **codex-cli:** read request_user_input as an ask of a question (T5585) ([4d9ff8d](https://github.com/teamrig/teamrig/commit/4d9ff8ddfbed50064f653e5437cd535739a3c1df))
* **codex:** a transcript reader over Codex CLI rollout lines, built from the source (T6195) ([6a28c84](https://github.com/teamrig/teamrig/commit/6a28c84e0c4754d4b6c4f822561de73fc3d8c863))
* **codex:** Codex CLI's models and the steps its person types (T6195) ([10a30f6](https://github.com/teamrig/teamrig/commit/10a30f69c620c33005ba715d14683e347feb6706))
* **codex:** wire Codex CLI's models and steps; sessions.open and sessions.resume partial (T6195) ([97f6dac](https://github.com/teamrig/teamrig/commit/97f6dacc88cc19010cb7f3ff043520b11ed518c2))
* **codex:** wire the rollout reader as Codex CLI's transcripts port (T6195) ([75add78](https://github.com/teamrig/teamrig/commit/75add780f965e61da238fc9aa31523cccde6941d))
* **hooks:** the sandbox writer runs a lead's rules write of its own team's rules (T6077) ([8908591](https://github.com/teamrig/teamrig/commit/8908591e0ddeb1d2797b693e5c6c1dd81a5e8792))
* **meeting:** the agenda lists each team's rules.md changes since the meeting before (T6077) ([722a279](https://github.com/teamrig/teamrig/commit/722a279bd0aec327ebec794e257417eb6c4c34a7))
* **restore:** read each session through the host it ran in (T6195) ([a4290db](https://github.com/teamrig/teamrig/commit/a4290db47edfe046ec8dc34a3e61f9897976c3e8))
* **rules:** a rules.md change log with each change's whole text before and after (T6077) ([fca2d9e](https://github.com/teamrig/teamrig/commit/fca2d9e79bf7478f107c836c0780a947f46f9fc4))
* **rules:** rules write replaces the lead's own team rules.md and logs the text before and after (T6077) ([431a373](https://github.com/teamrig/teamrig/commit/431a373c27c9dc0638d5f856a7e385aa32fffac3))
* **setup:** setup skills writes the marker files a host's skills port names beside its folder (T5584) ([daeb68c](https://github.com/teamrig/teamrig/commit/daeb68c134bb12699a9370492377d7795e4f1f5c))
* **sync:** issue sync --auto names a new issue's duplicate candidates (T3295) ([34dd077](https://github.com/teamrig/teamrig/commit/34dd077a178d4b276c794a8cfeaef97c0283d5e4))


### Bug Fixes

* **codex:** hold the rollout reader to a recorded Codex rollout (T6195) ([84e9d2f](https://github.com/teamrig/teamrig/commit/84e9d2f0389427caf35fe11564d1ecdd9958c0b9))
* **hooks:** the sandbox writer passes a teamrig line that only prints its help or version (T6198) ([5a21507](https://github.com/teamrig/teamrig/commit/5a21507bb1b9d6e7b4b033112f723b8fc6dec4bd))
* **hooks:** the sandbox writer takes a bare PowerShell comma list as one word (T6224) ([b446356](https://github.com/teamrig/teamrig/commit/b446356c8a0b94bfe2bcc155b36752f4feb6f560))
* **refresh:** the fresh start lists the inbox lines read after the handover was written ([#835](https://github.com/teamrig/teamrig/issues/835)) ([1dd6672](https://github.com/teamrig/teamrig/commit/1dd66721252b11f93aa31475667a0166a4133105))
* **rules:** a rules change's diff splits its line cap between removed and added lines (T6077) ([d65d76e](https://github.com/teamrig/teamrig/commit/d65d76ecf7f5250cada2bd8387cb9d906a9460ec))
* **rules:** rules write measures its size cap on the text it writes, padding too (T6077) ([7da672b](https://github.com/teamrig/teamrig/commit/7da672b4b141ce423e21fc631be990e4ea46f9cf))
* **rules:** rules write refuses a text holding a control character or bidi mark (T6077) ([84d53c1](https://github.com/teamrig/teamrig/commit/84d53c1b58fadd9f94a4ab05fe82dfd4c19a7c61))
* **rules:** the agenda's rules diff escapes control characters and bidi marks (T6077) ([497ed0a](https://github.com/teamrig/teamrig/commit/497ed0ab2939e5d8d422b5eeb4e916bfb396d787))
* **ship:** merge waits for GitHub to move the pull request to its pushed head (T5611) ([fa7091f](https://github.com/teamrig/teamrig/commit/fa7091f508df2e686324b4249e95766136dd028e))

## [0.524.0](https://github.com/teamrig/teamrig/compare/teamrig-v0.523.0...teamrig-v0.524.0) (2026-12-02)


### Features

* **status:** the status line and doctor check the team setup flow (T6213) ([22bc8ee](https://github.com/teamrig/teamrig/commit/22bc8eebaac412ab9c9cb39f86a0225c21ea6bc8))


### Bug Fixes

* **hooks:** an opening session's requirements note leaves out what its status line names (T6213) ([fcf8893](https://github.com/teamrig/teamrig/commit/fcf8893ff226a192f6559ae062090d00019b830a))
* **hooks:** the sandbox writer runs a line on the hook's host (T6225) ([ebbc88f](https://github.com/teamrig/teamrig/commit/ebbc88fc8640ed53c80acbf766998d4a34cdb77c))
* **install:** the install steps' requirement match names no AI CLI (T6213) ([65726b8](https://github.com/teamrig/teamrig/commit/65726b84bf39b94e846f28668bac91d1e57dcb41))

## [0.523.0](https://github.com/teamrig/teamrig/compare/teamrig-v0.522.0...teamrig-v0.523.0) (2026-12-01)


### Features

* **hooks:** a session opens with doctor's one-line status, in every AI CLI (T6213) ([3e67fd2](https://github.com/teamrig/teamrig/commit/3e67fd2e918b418ec2431d46b488d1b32c9390fa))
* **status:** a status report with its problems, one-line summary and doctor lines (T6213) ([18565af](https://github.com/teamrig/teamrig/commit/18565af82d78673f5c368b5e827a4e530c2bb49e))

## [0.522.0](https://github.com/teamrig/teamrig/compare/teamrig-v0.521.0...teamrig-v0.522.0) (2026-12-01)


### Features

* **permissions:** each AI CLI reads its allow rules in its own shape, and trim answers on one with none to read (T6164) ([35d76d1](https://github.com/teamrig/teamrig/commit/35d76d1aa8ef4afc884d5f4031d4ef8f7ed1092e))
* **setup:** setup scan names a Codex config that turns prompts off (T6163) ([dd98f5f](https://github.com/teamrig/teamrig/commit/dd98f5f28c9471505fa7534a7b59a54f6e756985))
* **ui:** teamrig ui runs teamrig-pane 0.89.0's released UI, pinned by its sha256 (T6177) ([23b3ee2](https://github.com/teamrig/teamrig/commit/23b3ee254c1c814184dd169df1bcfb91e734ec94))


### Bug Fixes

* **issues:** issue links skips a link GitHub refuses as a cycle and adds the rest (T6160) ([328f91a](https://github.com/teamrig/teamrig/commit/328f91a56da364ec0feeb424f520980e0081d160)), closes [#2833](https://github.com/teamrig/teamrig/issues/2833)
* **ship:** an older merge holds the landing turn per head it proves, not for the newer merge's own 20 min (T5056) ([8da43a3](https://github.com/teamrig/teamrig/commit/8da43a30b7663b8b444ee2cbb6d06158f6a5e711)), closes [#2775](https://github.com/teamrig/teamrig/issues/2775)

## [0.521.0](https://github.com/teamrig/teamrig/compare/teamrig-v0.520.0...teamrig-v0.521.0) (2026-12-01)


### Features

* **cli:** teamrig branch prune deletes the local branches whose work is on the base (T4636) ([d069a23](https://github.com/teamrig/teamrig/commit/d069a230d6284b6ef51f835b28cdee1946306851))
* **codex-cli:** the permissions port syncs teamrig's allow rules into rules/teamrig.rules (T6144) ([e60026f](https://github.com/teamrig/teamrig/commit/e60026fdaef2c67f26cdbddf8460a70851a1d88d))
* **codex:** setup hooks has Codex CLI read the team's other rules files, CLAUDE.md among them (T5577) ([de4abd5](https://github.com/teamrig/teamrig/commit/de4abd5724323b5f7074c43c77070849b9096b49))
* **codex:** the TOML writer keeps a root string list holding given strings (T5577) ([e15d7d8](https://github.com/teamrig/teamrig/commit/e15d7d80abfc32c9613faec0e965d949609f2975))
* **config:** a meeting's early notice comes 5 minutes before its slot, not 10 (T4299) ([031e3c3](https://github.com/teamrig/teamrig/commit/031e3c34cf5eb82f69c171497ee8806617807bb8))
* **config:** prompts.refusalTriage, whether hook refusals go to the security reviewer (T2971) ([b9bb31b](https://github.com/teamrig/teamrig/commit/b9bb31b90c29d8469bfa446a51a919568e16ac26))
* **delivery:** a line sample of the host lock and its rolling file (T4266) ([1276893](https://github.com/teamrig/teamrig/commit/1276893fc8255bff1c40244ed9772e9ee7535177))
* **delivery:** place the host line samples and hold them in the delivery write guard (T4266) ([efb9a53](https://github.com/teamrig/teamrig/commit/efb9a5319b43b856f26b7d667d225f7afaf9d348))
* **hooks:** a host's tool call says when a block after it withholds the whole answer (T5569) ([f7c3790](https://github.com/teamrig/teamrig/commit/f7c379030ef597e3af1c049eb9479efc69775da4))
* **hooks:** post each refusal of a tool call to the security reviewer while asks are refused (T2971) ([24b1d09](https://github.com/teamrig/teamrig/commit/24b1d09826de2a09bd520711fe737d617b2c23f9))
* **hooks:** read a tool call's refusal from a hook's output, and the reviewer's line for it (T2971) ([07553d2](https://github.com/teamrig/teamrig/commit/07553d2d50e18c9590d00e192d45cce77d6bd1c5))
* **hooks:** secret-redact blocks a result holding a secret where the host withholds it on a block (T5569) ([b0b040b](https://github.com/teamrig/teamrig/commit/b0b040bbca13a6fbfdaaefc5587bc9cf1b185ce5))
* **hooks:** session start shows a project's rules file the session's AI CLI cannot read (T6158) ([86b2a20](https://github.com/teamrig/teamrig/commit/86b2a201935adf8326cb84bc5c27929cfdc16bfe))
* **hooks:** the exec guard refuses a raw git worktree remove and hints teamrig worktree add (T4639) ([849ac20](https://github.com/teamrig/teamrig/commit/849ac20976ac9036cb57cb490eea84853fe50da2))
* **hosts:** a host's user hooks can ask for the team's other rules files at start (T6158) ([5cd7a90](https://github.com/teamrig/teamrig/commit/5cd7a906a8a8239cc1f1d0aa7d2f586fd0f6230f))
* **host:** the host's name comes from its adapter's declaration, its launcher built or not (T6154) ([d781146](https://github.com/teamrig/teamrig/commit/d781146c6a681ae9ef631883d8a88613bef364ae))
* **meeting:** a meeting start waits while another meeting is on in the tree; --switch ends it (T4299) ([280235c](https://github.com/teamrig/teamrig/commit/280235c802f521324478a8670557df62f30537e3))
* **meeting:** a meeting's notice names the meetings still on, with remind and switch (T4299) ([94b454e](https://github.com/teamrig/teamrig/commit/94b454e54a3c1a69bbd8239de0a81fa9118ff720))
* **meeting:** meeting move --in &lt;minutes&gt; moves a meeting to N minutes from now (T4299) ([d8aa988](https://github.com/teamrig/teamrig/commit/d8aa988756d105e3dae89d0371c349d197b967d7))
* **meeting:** the daily meeting start waits while another meeting is on in the tree (T4299) ([5725610](https://github.com/teamrig/teamrig/commit/5725610a46fa3f8c9e02d7db3bc608a018f04552))
* **permissions:** a permissions document type and a JSON settings document for hosts (T6144) ([d901a9b](https://github.com/teamrig/teamrig/commit/d901a9ba0a8226659c07aa590c0adff1e591470a))
* **permissions:** a permissions.allow-sync feature holds the synced allow rules apart from the routes (T6144) ([b49230d](https://github.com/teamrig/teamrig/commit/b49230dc73f7a16cf517e1e41b194f9eb4770f75))
* **queue:** the dispatcher samples the host lock's line once a minute (T4266) ([8d06e2b](https://github.com/teamrig/teamrig/commit/8d06e2baf3529ff38a4ac85961bf806ec3b68919))
* **setup:** the host port takes the instruction file names the team's other hosts read (T5577) ([460ca6e](https://github.com/teamrig/teamrig/commit/460ca6ef038042d41ab5a2d42ef15f143f7191d2))
* **worktree:** plan and apply a prune of the local branches whose work is on the base (T4636) ([15288ae](https://github.com/teamrig/teamrig/commit/15288aeac863ce5f057409f196b5f51241d6d441))


### Bug Fixes

* **automode:** trusted routes are optional; install syncs the allow rules on a host without them (T6144) ([45f7d1a](https://github.com/teamrig/teamrig/commit/45f7d1a698c5ee29977d207e81e0019daecf4e5e))
* **git:** every kit git run sets core.fsmonitor=false over the repository's config (T6144) ([d702ffc](https://github.com/teamrig/teamrig/commit/d702ffc17d8dbe0b10afd8efd9b8a88e7e4f8dad))
* **hire:** the resume verdict and the rehire lines name the host the session ran in, never Claude Code (T6154) ([ea0cf50](https://github.com/teamrig/teamrig/commit/ea0cf5061ad563ba693450211907c62b94cb4b2e))
* **hooks:** a guard's posted answer counts even when its thread fails after it ([#829](https://github.com/teamrig/teamrig/issues/829)) ([47a3c9e](https://github.com/teamrig/teamrig/commit/47a3c9ea65080af0cf556f572a70f91105cb2343))
* **hooks:** a hook's process ends once its answer is out, so a dropped refusal report cannot hold it (T2971) ([a4b921a](https://github.com/teamrig/teamrig/commit/a4b921a1ad874a1398040940a9bc5c2ac0319f20))
* **hooks:** a refusal's report is dropped past 2.5 s, so the hook answers inside its timeout (T2971) ([5fb717f](https://github.com/teamrig/teamrig/commit/5fb717fe158a94522760b8ddf5ceec2ca561726c))
* **hooks:** a refused gh review or pull request merge names teamrig pr approve and pr merge (T4639) ([341085f](https://github.com/teamrig/teamrig/commit/341085ff757d2df85bfb12651dafd282eae9af9d))
* **hooks:** the guide tables only the raw git routes, and names each gh route's command in its gh write text (T4639) ([b35cd72](https://github.com/teamrig/teamrig/commit/b35cd72dba9c0871f68739ad510f08d23d125164))
* **hooks:** the prompt secret block names the host the person types in, never Claude (T6154, T5812) ([f2f868e](https://github.com/teamrig/teamrig/commit/f2f868e46c9583d69d04a124e84249ebbf25ad4c))
* **hooks:** the tab bind and title rename notes name the session's own host, never Claude Code (T6154) ([88c7cff](https://github.com/teamrig/teamrig/commit/88c7cff3448ced1522a0750e6df9428c69c79584))
* **host:** a host no shipped adapter is keeps its launcher's name, never the default host's (T6154) ([fa456e6](https://github.com/teamrig/teamrig/commit/fa456e65672e8fae5a9ed48af0304be00a1766ef))
* **inbox:** a compaction has the prompt hook show its unread lines again (T4228) ([519e103](https://github.com/teamrig/teamrig/commit/519e10374565bfeddb41be37b43b1e67c1eb608e))
* **open:** a pid the system would not describe runs a session unknown, and restore never reopens or ends it (T3496) ([12794db](https://github.com/teamrig/teamrig/commit/12794db0bdc7a0dc10338c3dfc84ffd795f8408b))
* **open:** a resumed session's first prompt and the OPENED line name the host it resumes in, never Claude Code (T6154) ([fff062f](https://github.com/teamrig/teamrig/commit/fff062fc0396a4a93531087a18625c15eb119590))
* **permissions:** on Codex CLI install pins teamrig to the kit launchers, so its allow rules approve no other file of that name (T6144) ([2bd7395](https://github.com/teamrig/teamrig/commit/2bd73957af0610b2b0ea5ec05e581c28868170b0))
* **restore:** restore and worktree remove speak of AI CLI sessions, never Claude Code (T6154) ([7702c37](https://github.com/teamrig/teamrig/commit/7702c376f6b05df98f9fd34d5166305e1f19a860))
* **sessions:** close, sessions and the idle pass name a session's own host, or its AI CLI process, never Claude Code (T6154) ([d7e8461](https://github.com/teamrig/teamrig/commit/d7e8461a4d5a8514f1f16e2d1d9b23f706773ced))
* **sessions:** the second-run refusals, the record failure, /teamrig and worktree remove name the host, never Claude Code (T6154) ([a0c036a](https://github.com/teamrig/teamrig/commit/a0c036a168f8f3a820dd773fc611eb62f9cde3e5))
* **tabs:** the tab title falls back to the host's name and names the host that holds it, never Claude Code (T6154, T5079) ([ff7d0ed](https://github.com/teamrig/teamrig/commit/ff7d0ed0b2121a68476acfaa9c4f621e449da7f6))
* **worktree:** branch prune keeps a branch on the base by subject but not by patch (T4636) ([6a22596](https://github.com/teamrig/teamrig/commit/6a2259698c97959adc8a3d3c9bb64563895f0a03))

## [0.520.0](https://github.com/teamrig/teamrig/compare/teamrig-v0.519.0...teamrig-v0.520.0) (2026-12-01)


### Features

* **ci:** a host-word check counts the AI CLI words in the core's code (T6153) ([ff629e7](https://github.com/teamrig/teamrig/commit/ff629e7c0df126ac99c43da0dde11421846df221))

## [0.519.0](https://github.com/teamrig/teamrig/compare/teamrig-v0.518.0...teamrig-v0.519.0) (2026-11-30)


### Features

* **codex:** the TOML reader names the lines it cannot read (T6012) ([b2fab8f](https://github.com/teamrig/teamrig/commit/b2fab8fd99c6cac21cf1181718659f7085bf2cf0))
* **compact:** teamrig compact copies the files it replaces to the team's backups first and refuses if a copy fails (T6072) ([849998e](https://github.com/teamrig/teamrig/commit/849998e5fe6fcc4e1f4367ad3ea189b09d462978))
* **config:** open.restriction sets the sandbox and approval every start passes (T6012) ([41a996c](https://github.com/teamrig/teamrig/commit/41a996c1da26031f44d9702ed00cedffb68740ad))
* **config:** open.restriction.network pins whether a session's commands reach the network (T6012) ([9836781](https://github.com/teamrig/teamrig/commit/98367810231ff0629bd444fbf9047a1b8161258e))
* **deploy:** refuse a deploy whose pulled range carries work the owner's approval does not cover (T6041) ([109a905](https://github.com/teamrig/teamrig/commit/109a90554b9a26b790093cd0ded66384f985676c))
* **deploy:** weigh the owner approval of each task a pulled range's commits name (T6041) ([6e5097d](https://github.com/teamrig/teamrig/commit/6e5097df0103732509ab9fc47cc629c021c9361b))
* **github:** the issue host reads the name a repository goes by now ([#1496](https://github.com/teamrig/teamrig/issues/1496)) ([7c78a6d](https://github.com/teamrig/teamrig/commit/7c78a6d965c1140a89878903f1a9ca7d52eaeba9))
* **hooks:** a fixed order says when a start is looser than the sandboxed caller (T6012) ([ea3fe46](https://github.com/teamrig/teamrig/commit/ea3fe467506d70ee1f28789bf83fd6ba169b2f00))
* **hooks:** a hire through the sandbox writer adds no session that starts looser than its caller (T6012) ([0f6aaff](https://github.com/teamrig/teamrig/commit/0f6aaff5346272d9b662de4b90834407debba741))
* **hooks:** a lead opens a session through the sandbox writer only when it starts no looser than the lead (T6012) ([11c7891](https://github.com/teamrig/teamrig/commit/11c7891ddd420d2d5846bc4103928e93a1569f73))
* **hooks:** team create through the sandbox writer gives the new team its caller's restriction (T6012) ([d75e66a](https://github.com/teamrig/teamrig/commit/d75e66a24b6db54d7806f8d4cf5acedd26ab2fc0))
* **hooks:** the sandbox writer holds a session's pinned network no looser than its caller's (T6012) ([3d53b70](https://github.com/teamrig/teamrig/commit/3d53b70fe430fd1b8b952cf1c73e0c664f802c5b))
* **jira:** a project in connectors.jira.projects may name its own JQL pick (T5917) ([1565e85](https://github.com/teamrig/teamrig/commit/1565e856eee29c5f8cbfe85999acdfcff34ed1c7)), closes [#2672](https://github.com/teamrig/teamrig/issues/2672)
* **jira:** a scoped list searches a project by its JQL pick in place of assigned and labels (T5917) ([5cf092f](https://github.com/teamrig/teamrig/commit/5cf092f34bca60753163d86f4067302a928f84fc)), closes [#2672](https://github.com/teamrig/teamrig/issues/2672)
* **open:** a workspace-write Codex start pins its network, write roots and temp folders (T6012) ([cb4aa17](https://github.com/teamrig/teamrig/commit/cb4aa17525ae96208b6f309feccd77b67ffca89c))
* **open:** refuse a restricted start while a project config file would loosen it past the pinned flags (T6012) ([0e99017](https://github.com/teamrig/teamrig/commit/0e9901789c629c3395298405919a9123bc141b98))
* **owner-proof:** teamrig uses Windows Hello for the owner proof on Windows (T5967) ([00d41ea](https://github.com/teamrig/teamrig/commit/00d41ea5b68256bc48a745a8e596567b2c41ed01))
* **owner:** teamrig owner enrol makes and pins the owner's proof key in one gesture (T6015) ([24debd7](https://github.com/teamrig/teamrig/commit/24debd772b2ecbfb2c02659ff387e34ac4a914b8))
* **register:** a compact backup keeps a dated copy of each state file before it is replaced (T6072) ([cb1def0](https://github.com/teamrig/teamrig/commit/cb1def04c600da68062b7b7686e23a7f993e9961))
* **setup:** team create --network on|off writes open.restriction.network (T6012) ([bc3acf0](https://github.com/teamrig/teamrig/commit/bc3acf0ac76114b2f444ba738dc6d59c466a536b))
* **setup:** team create --sandbox and --approval write the new team's open.restriction (T6012) ([92dc526](https://github.com/teamrig/teamrig/commit/92dc5263b0e7aba9dfa8ea1bad5b823ff1ffacbe))
* **sync:** a place's own pick decides its import scope, and a new or changed pick waits for --yes (T5917) ([ae7bef7](https://github.com/teamrig/teamrig/commit/ae7bef77342ae70033117724bd576ba44e21f151)), closes [#2672](https://github.com/teamrig/teamrig/issues/2672)


### Bug Fixes

* **config:** config set of a gated key reads the recorded enrolment, so emptied pins turn it down (T6042) ([bee0b2c](https://github.com/teamrig/teamrig/commit/bee0b2c0dda7cd95ea844f09c92106dcb572f232))
* **deploy:** deploy reads the recorded owner enrolment, so emptied pins turn its approval check down (T6041) ([9f76504](https://github.com/teamrig/teamrig/commit/9f76504606c7569b5609493c9698eb8b02f11b01))
* **github:** a done or dropped import gives way to a team task linking the same issue ([#1496](https://github.com/teamrig/teamrig/issues/1496)) ([66e2eef](https://github.com/teamrig/teamrig/commit/66e2eef4007d59465ed5a804e1cb1c96ff9b8dab))
* **issues:** the sync matches a renamed or moved repository's issues to the tasks under its old name ([#1496](https://github.com/teamrig/teamrig/issues/1496)) ([52af065](https://github.com/teamrig/teamrig/commit/52af0657f3614272e0d481954507d5a86a7dc842))
* **open:** a project config sets a sandbox or approval key only where the start pins it (T6012) ([5dfd0bc](https://github.com/teamrig/teamrig/commit/5dfd0bc8d609732f9b2d6c5f692bac1ffa10af03))
* **open:** a restricted Codex start allows only listed project config keys and no project hooks file (T6012) ([ce28ba4](https://github.com/teamrig/teamrig/commit/ce28ba477e117e8ad83faf663c2c644ac4195b78))
* **open:** a restricted Codex start refuses a project config holding a multi-line string quote (T6012) ([d772ce5](https://github.com/teamrig/teamrig/commit/d772ce5a9db84ba1776f10bcf29f21c690e3a57c))
* **open:** a start refuses a network set under any sandbox but workspace-write (T6012) ([f440bf0](https://github.com/teamrig/teamrig/commit/f440bf04f9304294cac15f58e96f0a6c0b6c04fa))
* **open:** a start refuses while open.restriction has a config problem, never running on its default (T6012) ([52c149d](https://github.com/teamrig/teamrig/commit/52c149d0c5f94f584e4c2bfff13ea5979091b62c))
* **owner-proof:** an emptied owner.proof.pins turns the proof down, never off (T6042) ([6f23b85](https://github.com/teamrig/teamrig/commit/6f23b858de175a80427af8ac82594587bcc5e1b7))
* **owner-proof:** the Windows Hello adapter accepts only a drive-letter Windows folder (T5967) ([746bd3d](https://github.com/teamrig/teamrig/commit/746bd3da506f93badc22f2599bff79c95341676f))
* **owner:** owner enrol refuses once a key was ever enrolled, though the pins were emptied since (T6015) ([53f4699](https://github.com/teamrig/teamrig/commit/53f4699604ed625e613fe0b4447200ffa8381c50))
* **ship:** a merge GitHub says is already in progress is waited on, never called again (T3011) ([a25bd6a](https://github.com/teamrig/teamrig/commit/a25bd6a884cd498d1e52e348d58e88199647d7a4))

## [0.518.0](https://github.com/teamrig/teamrig/compare/teamrig-v0.517.0...teamrig-v0.518.0) (2026-11-30)


### Features

* **github:** every issue form opens with a required TL;DR (T3249) ([9c33068](https://github.com/teamrig/teamrig/commit/9c3306846095b7eed6af2bb868e48d34c72290a0))
* **issues:** issue sync --push --fields previews the field push before it is turned on (T6109) ([b9f3987](https://github.com/teamrig/teamrig/commit/b9f3987daebcfed2a8ce751a1ffb70237d41686f))
* **sync:** a place that left a tracker's scope gets a LEFT SCOPE line, its open tasks untouched (T5300) ([f725fa8](https://github.com/teamrig/teamrig/commit/f725fa8000b18f4843ba0a8b8dfc2bb8b23d42d2))
* **ui:** teamrig ui runs teamrig-pane 0.88.0's released UI, pinned by its sha256 (T6099) ([18fb790](https://github.com/teamrig/teamrig/commit/18fb7904660229e93d547a668ad1e9de81b94537))


### Bug Fixes

* **antigravity:** set thread main in transcript reader and align budget declarations ([a1be1af](https://github.com/teamrig/teamrig/commit/a1be1afa56a99f5aec1d3b85e6038c84340dbf6c))
* **hooks:** a gh write with no teamrig command says a person does it on GitHub, not the lead on the saved key (T5297) ([8c009d6](https://github.com/teamrig/teamrig/commit/8c009d65c813cf63db0590f1ac9eac88a9b58959))
* **jira:** the trust rule's import key is refused for good, naming the connector's projects as the one way (T5300) ([b161a37](https://github.com/teamrig/teamrig/commit/b161a37e7bc4e500ad1ed9bc4acac6269f0c144d))

## [0.517.0](https://github.com/teamrig/teamrig/compare/teamrig-v0.516.1...teamrig-v0.517.0) (2026-11-30)


### Features

* **check:** check flags a team with no security reviewer or delivery owner, or one it cannot reach (T5477) ([40ec497](https://github.com/teamrig/teamrig/commit/40ec497d0941fee18a7730694ecfb8b13221db91))
* **config:** config set of an owner-gated key asks the owner's own proof (T5900) ([11e7010](https://github.com/teamrig/teamrig/commit/11e70109e092457dc29afb601f79a6142c68f846))
* **hire:** hire --role security|delivery fills the job from a brief and holds the role (T5477) ([aa7fffa](https://github.com/teamrig/teamrig/commit/aa7fffa3d00f7d152cfc08227f88572a8055cead))


### Bug Fixes

* **restore:** a restored tab outside any team resumes through the session launcher, so the CLI no longer stays resident for its life (T5759) ([b92f34e](https://github.com/teamrig/teamrig/commit/b92f34e38dccefcc5cecbfb495570b92bd9bcb91))

## [0.516.1](https://github.com/teamrig/teamrig/compare/teamrig-v0.516.0...teamrig-v0.516.1) (2026-11-30)


### Bug Fixes

* **read:** events --publish serves finished tasks over RETAIN_DAYS (8), not 7 (T5999) ([02fc3ef](https://github.com/teamrig/teamrig/commit/02fc3ef87a66c2c11080814fc3723a15d62a15e8))

## [0.516.0](https://github.com/teamrig/teamrig/compare/teamrig-v0.515.0...teamrig-v0.516.0) (2026-11-29)


### Features

* **cli:** teamrig issue read marks a thread, and every issue write first checks it is as read (T3211) ([deac351](https://github.com/teamrig/teamrig/commit/deac35115175f911745ec41fb588c315820b91fd))
* **github:** issue migrate opens a design row and assigns it to the design assignees ([#1491](https://github.com/teamrig/teamrig/issues/1491)) ([567abfc](https://github.com/teamrig/teamrig/commit/567abfcc93b133d9941fcc1576c77e08367025b1))
* **github:** keep a thread as the session read it, and name each change since before a write (T3211) ([db7d2c2](https://github.com/teamrig/teamrig/commit/db7d2c26f5fb58e46a3e02f9501bc463bbaeed6f))
* **hooks:** a file tool's write of the delivery queue's own files is refused (T4265) ([3d19423](https://github.com/teamrig/teamrig/commit/3d19423b713b215d2cad1962aff20308b3462dda))
* **hooks:** the sandbox writer runs team create for a lead, under its own team (T6012) ([5b052d9](https://github.com/teamrig/teamrig/commit/5b052d9eedb7976d55ef8f5f6573f94bdf3cad76))
* **hooks:** the sandbox writer takes hire and retire for a lead (T6012) ([5a00338](https://github.com/teamrig/teamrig/commit/5a0033838da10e668f24b39d26424420e18caff2))
* **hooks:** the sandbox writer's one bootstrap, team create of a new team, binds an unbound tab as its lead (T6012) ([3a33467](https://github.com/teamrig/teamrig/commit/3a33467ddd00db34351b14f9c1bc757e648ed435))
* **issues:** a host that checks a thread is as the session read it before each write on it (T3211) ([59a430f](https://github.com/teamrig/teamrig/commit/59a430fddf6d2d4b9001fd576248003eb4c96a13))
* **issues:** keep each session's thread marks in one small file in the team state (T3211) ([1790404](https://github.com/teamrig/teamrig/commit/179040496d9d86d19aef2d0ff68c058ac43a1195))
* **issues:** read a thread whole for the stale-write mark (T3211) ([80037cd](https://github.com/teamrig/teamrig/commit/80037cdaeb143d837cca723b7b88c43815ddc6d9))
* **issues:** the stale-write gate tells a stale thread from one it could not read (T3211) ([4dc833a](https://github.com/teamrig/teamrig/commit/4dc833a19d7758af6fa53befe69bfa3904604ead))
* **issues:** the status push assigns an open design issue to the design assignees ([#1491](https://github.com/teamrig/teamrig/issues/1491)) ([d074d99](https://github.com/teamrig/teamrig/commit/d074d995e9e049b7119bbe5ccc5b00b6436d195c))
* **ledger:** a refusal record may name no wait, for a step refused at once (T4265) ([3bdd815](https://github.com/teamrig/teamrig/commit/3bdd815bd661141b01802bd0efb50d156fc563bb))
* **queue:** a detached step's words meet the Bash guards before it waits (T4265) ([15f5151](https://github.com/teamrig/teamrig/commit/15f5151c46cdc5c6ac84a4e9e625737a89ea885d))
* **register:** list and show print each level by its team's or person's label (T5205) ([c4ecb92](https://github.com/teamrig/teamrig/commit/c4ecb92d9df7cc66464b6ebfc146a525b16a5428))
* **release:** a CLI that mints and revokes the teamrig-release App's token in a workflow step (T5390) ([6740075](https://github.com/teamrig/teamrig/commit/6740075f57bf9167fd0e4f431ff17480ad8d473d))
* **team:** team create --new refuses a team whose config is already there (T6012) ([b19a1c4](https://github.com/teamrig/teamrig/commit/b19a1c4c18fec9ee3fde9989339196ba37f4db51))
* **team:** team detach makes a team of your tree a root team of its own, the owner's --yes writing it (T5950) ([849fd82](https://github.com/teamrig/teamrig/commit/849fd82c3f093adde07d1c3d99f61b1da14a54a4))


### Bug Fixes

* **budget:** a Code Mode run's inner calls count as tools of its call, not as calls (T6034) ([ce8446c](https://github.com/teamrig/teamrig/commit/ce8446caa4f585fd80d7c98d869b8dff57e575fd))
* **env:** programs that run the team's code drop credentials by name shape too (T4052) ([69650cc](https://github.com/teamrig/teamrig/commit/69650cc3d858b7dd8e7970738566b90c262eb5ed))
* **features:** tracker.thread-read's doc fits the 100-character row (T3211) ([eaff2a4](https://github.com/teamrig/teamrig/commit/eaff2a403abbb8a37d1b45fe92df3ee6be63c60e))
* **hooks:** hook guards runs the delivery write check with pass-record-guard, as the hook does alone (T4265) ([bfebfa5](https://github.com/teamrig/teamrig/commit/bfebfa506b319daef7d077d8b9e8915d85a100e5))
* **hooks:** the exec guard reads teamrig issue read as teamrig's, not gh's (T3211) ([1656757](https://github.com/teamrig/teamrig/commit/165675715a6579793e6e84392b43c608ed192f10))
* **hooks:** the sandbox bootstrap refuses a tab already bound to a team (T6012) ([fad2a6e](https://github.com/teamrig/teamrig/commit/fad2a6e8d67fa33f5417d9223df1165affd7f5d2))
* **hooks:** the sandbox bootstrap ties only the folder it checked, and binds only a team its run made (T6012) ([56c49ed](https://github.com/teamrig/teamrig/commit/56c49edf91d14a480c97918e8e546d6d15fa0ff6))
* **issues:** a thread read's types live apart from the node-only hashing, so the browser entries stay node-free (T3211) ([808bf49](https://github.com/teamrig/teamrig/commit/808bf49175cf4cb0394b66f0a207bab35ae11776))
* **queue:** the detached step's guard event names no permission mode, as main's hook event now asks (T4265) ([40ffdc8](https://github.com/teamrig/teamrig/commit/40ffdc8d21afbc00acc909cd5017b5c94eda21d2))
* **register:** an inbox write error on a notice line warns, never fails the landed write ([#745](https://github.com/teamrig/teamrig/issues/745)) ([04f2516](https://github.com/teamrig/teamrig/commit/04f2516e3c1a759ec43e0fbc287abe11d7e62de3))
* **release:** a release head that cannot merge in its slot takes main's commits once its ci ended (T6044) ([7f5d5c6](https://github.com/teamrig/teamrig/commit/7f5d5c6f11b8cce6edb21f34511fbc05891d7381))
* **release:** release-please signs off as the bot that writes the release pull request (T6071) ([5594807](https://github.com/teamrig/teamrig/commit/559480763004a177c9ffbab52f277480a34cef21))
* **release:** release-please writes with a second App that bypasses no ruleset (T5390) ([961361d](https://github.com/teamrig/teamrig/commit/961361d42628054e2af911b965da512330f86d55))
* **release:** the gate takes a ci run's end only from this repository's release head (T6044) ([5a0d348](https://github.com/teamrig/teamrig/commit/5a0d3486f0fe97032eebcc82bf5343633f9b9eb2))
* **release:** the release job takes a ci run's end only as release-merge.yml does (T6044) ([7bfabfc](https://github.com/teamrig/teamrig/commit/7bfabfcd8d33cc46a3cf1f7c57980b77b6c74ef8))
* **release:** the teamrig-release App opens the release pull request, so its ci runs start unheld (T5390) ([94e0c13](https://github.com/teamrig/teamrig/commit/94e0c138f41510500c403d05136343dd5b85a5de))
* **setup:** team create names the host it runs on in the new team's config (T6012) ([ebaa8aa](https://github.com/teamrig/teamrig/commit/ebaa8aa458e4b2aee0484cd25a5665f1656dcbc2))
* **ship:** a merge catch-up refuses a commit added to the branch after the approval (T4710) ([340cee9](https://github.com/teamrig/teamrig/commit/340cee9f26993e6a3495af4fd92d0887afc18aa4))
* **team-move:** list the session thread-mark file as team state (T3211) ([f134dac](https://github.com/teamrig/teamrig/commit/f134dacf35380f6d9e38f9ad14506213aef9a328))


### Performance Improvements

* **github:** the runner reads one pull request and one page of its reviews, nothing more (T3211) ([474b3ad](https://github.com/teamrig/teamrig/commit/474b3ad80b2191d9637bd6e1e6aa4e7465f23fbc))

## [0.515.0](https://github.com/teamrig/teamrig/compare/teamrig-v0.514.0...teamrig-v0.515.0) (2026-11-29)


### Features

* **hooks:** the install guard keeps a session from writing a team's import record (T5950) ([5b06b6d](https://github.com/teamrig/teamrig/commit/5b06b6d487f7ac2748d78c70d5a8868e8550215e))
* **hooks:** the install guard keeps a session out of a team import's staging folder (T5950) ([27d9ee9](https://github.com/teamrig/teamrig/commit/27d9ee9f4cb2a7109fda4213aed2d8d76efdd51c))
* **register:** an imported event clears a task's audits, owner card and approval (T5950) ([b46e1cc](https://github.com/teamrig/teamrig/commit/b46e1ccb2f82982c6e95a450b99ed48d001602c8))
* **team-move:** a team import appends an imported event to each task it leaves an audit, card or approval behind (T5950) ([aeec740](https://github.com/teamrig/teamrig/commit/aeec7402f08aa3bc8e9132ca441ae2fd2f6522fd))
* **team-move:** a team import stages every team, then moves each into place (T5950) ([b1efc69](https://github.com/teamrig/teamrig/commit/b1efc69b7860cf56bd357d2fdee3115be1cafd37))
* **team-move:** the writes of a team export's bundle, the manifest with its sha256 (T5950) ([67ddaf7](https://github.com/teamrig/teamrig/commit/67ddaf7ebf8a21954b9ad7a51da3fb0863560296))
* **team-move:** the writes of a team import, each team's files and its import record (T5950) ([44cd666](https://github.com/teamrig/teamrig/commit/44cd66674c8271291ce22120f5a4877ef0e19149))
* **team:** team export --yes writes the bundle, the owner's step alone (T5950) ([632bef7](https://github.com/teamrig/teamrig/commit/632bef7f710212e1fe8a655c2ff25d35234940c9))
* **team:** team import --yes --manifest-sha writes the teams, the owner's step alone (T5950) ([555f63b](https://github.com/teamrig/teamrig/commit/555f63b9902d5de1e2fdcba3f67c9cbc29ffd7cf))


### Bug Fixes

* **cli:** a settings writer's preview, its run without --yes, logs no act (T5950) ([531cfa7](https://github.com/teamrig/teamrig/commit/531cfa7fbe803aaba0ca364aee4581878b9137d1))
* **hooks:** a guard set run on a host the team does not list keeps its refusal, as a single guard does (T6028) ([05bd9d7](https://github.com/teamrig/teamrig/commit/05bd9d75dd42b39969b8aa3b98fbb4df82817507))
* **hooks:** the prompt refusal names the AI CLI the session runs in, not always Claude Code (T6014) ([3c5e1a3](https://github.com/teamrig/teamrig/commit/3c5e1a30f2c16b3e4627540328d91deb0cb3989b))
* **hooks:** the prompt refusal tells a host or shell with no synced rule to run a teamrig read as one plain line (T6014) ([533f5b6](https://github.com/teamrig/teamrig/commit/533f5b68cafc8d90aff7d370f763d447682a57e6))
* **ship:** merge --release lands through the merge queue when repos.json says so (T5853) ([1cf59fb](https://github.com/teamrig/teamrig/commit/1cf59fbf640d644877a1b6b4c34aaa5dff0ef728))
* **team-move:** a team import clears a task's security verdict and owner decision, with no card too (T5950) ([b3d58ba](https://github.com/teamrig/teamrig/commit/b3d58ba258da74b611af359640daac73ae7ada95))
* **team-move:** a team import refuses a link on its staging path and re-reads each staged team before its move (T5950) ([a4631cb](https://github.com/teamrig/teamrig/commit/a4631cb2f7c378e0f09b29f1a7259c9de89b86c9))
* **team:** team export --yes writes each bundle file only where none is yet (T5950) ([05fa75f](https://github.com/teamrig/teamrig/commit/05fa75f23e6031ca937eafa11eeaa433c892762b))

## [0.514.0](https://github.com/teamrig/teamrig/compare/teamrig-v0.513.0...teamrig-v0.514.0) (2026-11-29)


### ⚠ BREAKING CHANGES

* **ui:** the ui.path config key is gone; a config naming it is reported as no longer read, with what to delete, and its other keys are still read; run `npm run ui:dev` in teamrig-pane to run a UI checkout instead.

### Features

* **cli:** repoGlobsOf joins every shipped host's repository globs with the run's host (T3448) ([feac6b3](https://github.com/teamrig/teamrig/commit/feac6b346a9dca5a8d4bbafdcc9557654df1c8c0))
* **cli:** the answerer clears its own low-risk outside pull request in teamrig pr (T3448) ([8db14a3](https://github.com/teamrig/teamrig/commit/8db14a347643f13f8c28ee2a83bea4817299c635))
* **config:** github.sensitivePaths, the globs whose outside change security passes first (T3448) ([f7e63eb](https://github.com/teamrig/teamrig/commit/f7e63ebb61a0c2ab179c811f9274cbc788cdfd48))
* **config:** name the keys of a team config its schema does not describe (T5950) ([396a707](https://github.com/teamrig/teamrig/commit/396a70718d0e2470fe683b2664541d3da7dc3ae6))
* **config:** path-valued keys accept ~ and ~/ as the user's home folder (T5936) ([41b9fcb](https://github.com/teamrig/teamrig/commit/41b9fcb2ae3da39a38c91aef3f419624e4a5dc5e)), closes [#2618](https://github.com/teamrig/teamrig/issues/2618)
* **config:** replies.targetHours, how long each kind of thread may wait for an answer (T5796) ([5fb1812](https://github.com/teamrig/teamrig/commit/5fb18124ba8fcd27fda7ab1c34933cb2ba905a91))
* **connectors:** GitHub and Jira declare their level names (T5206) ([f70d989](https://github.com/teamrig/teamrig/commit/f70d9896c354d4408b2f8821a29cf9597d2f3a54))
* **core:** a folder walk that names a link and never enters it (T5950) ([c20c77f](https://github.com/teamrig/teamrig/commit/c20c77ff241ba62c3760183d815e5ab5c1dcee3f))
* **events:** events --publish builds the team-wide documents once for every tab (T5655) ([0072759](https://github.com/teamrig/teamrig/commit/00727590d44d5fc7055f1bd00208a51dc48100a1))
* **home:** the team's paths name the published documents folder and the publisher's lock (T5655) ([769c0ea](https://github.com/teamrig/teamrig/commit/769c0ea816061e0b114d9b55157d5c29e49d0a15))
* **hosts:** each host names the repository paths that change its sessions (T3448) ([29fe44e](https://github.com/teamrig/teamrig/commit/29fe44e723baaa8f3eb83ef5c773ac21c412838a))
* **interface:** sessions serves each member's service roles and whether it is the GitHub watcher, as interface 1.14 (T4063) ([c2ba160](https://github.com/teamrig/teamrig/commit/c2ba16061a79be4d1f41b7f7ddb42994a8806e1a))
* **interface:** the served interface is 1.12, the minor that adds tasks' finishedSince (T5820) ([05e4916](https://github.com/teamrig/teamrig/commit/05e4916ada9d0066a73fb53d69c2826012a1745d))
* **jira:** a scoped API token signs in at Atlassian's gateway, a classic one with security's warning (T5922) ([eccb8eb](https://github.com/teamrig/teamrig/commit/eccb8eb83ddd9268a3f216c676b0287ec7215eaf))
* **jira:** connectors.jira.signIn picks the sign-in, a scoped token by default (T5922) ([82874ae](https://github.com/teamrig/teamrig/commit/82874ae791d821dab9e6697bb20aac5abd091c84))
* **kit:** a session start and kit install name a damaged kept copy they copied again (T5844) ([0484880](https://github.com/teamrig/teamrig/commit/0484880f1f5686b76b89fb15980c7bb3b73b22e7))
* **kit:** a session start writes the kit launcher under the install lock from the intact current copy (T5842) ([8646d57](https://github.com/teamrig/teamrig/commit/8646d57a5f2b6ddf418fe5130ce8f4c3013a8cae))
* **kit:** the install mark covers the kit launcher bin/teamrig.mjs (T5842) ([c86e19d](https://github.com/teamrig/teamrig/commit/c86e19df35bad5e53fcb61d3999753ba835ea271))
* **kit:** the kit launcher is written under the install lock, only from an intact current copy (T5842) ([b7919da](https://github.com/teamrig/teamrig/commit/b7919da43060d04581e0edb6cb492fb26599b002))
* **levels:** levels.names auto reads the one tracker in use that declares its names (T5206) ([4b84232](https://github.com/teamrig/teamrig/commit/4b842328a4798b5f3e76da032bfe543c1441c7b3))
* **lock:** FileLock.hold takes a lock once and keeps it until released (T5655) ([3a2ecb3](https://github.com/teamrig/teamrig/commit/3a2ecb32d61658281581b4457a216299d8f51635))
* **merge:** a merge command learns the check scope from delivery.repos.&lt;n&gt;.merge.checks (T3421) ([449d15b](https://github.com/teamrig/teamrig/commit/449d15b4dac5f4106d9edc79d5ccbe30e087d08f))
* **open:** a session launcher script runs each launch step and its host program in the tab (T5757) ([7d1bda9](https://github.com/teamrig/teamrig/commit/7d1bda9653a358da6b00313ce7b515d2df75ebab))
* **open:** launch --step hands one start of the host program to a session launcher (T5757) ([5bf11e8](https://github.com/teamrig/teamrig/commit/5bf11e8f4751bfdd5edce2c1958f79d56f08c67f))
* **owner-proof:** a Windows Hello proof adapter running one pinned PowerShell script (T4758) ([c0e78cb](https://github.com/teamrig/teamrig/commit/c0e78cb0199bfa6a752ff9c27458e5bc1412b2a3))
* **owner-proof:** teamrig shows the act and the challenge's short code before the key's prompt (T4758) ([469100b](https://github.com/teamrig/teamrig/commit/469100bf261d92cede18c91316756ea35cf1b49e))
* **owner:** owner decide signs the approval card's commit, and the Decided refuses a proof for another (T5900) ([2d08968](https://github.com/teamrig/teamrig/commit/2d0896878575085b54c34cabbafa2b4f13a93a64))
* **permissions:** name the service roles a session holds by name (T4063) ([c298ccc](https://github.com/teamrig/teamrig/commit/c298ccc5ccd44e44824c6b7c42b6fe35b97d76e8))
* **plugin-api:** a connector may declare levelNames, what its tracker calls each level of work (T5206) ([f52d21d](https://github.com/teamrig/teamrig/commit/f52d21df336f22a6dec89eec2d7804183f2b534a))
* **read:** teamrig read tasks --finished-within serves only recent done and dropped tasks (T5820) ([792375d](https://github.com/teamrig/teamrig/commit/792375dfeef5eb654ea873ed3bcc1d5c89777701))
* **read:** the published sources serve the team-wide documents and every session's inbox stamps (T5655) ([0e8c27f](https://github.com/teamrig/teamrig/commit/0e8c27fbe4d7bbefbc9cb1deadece1d028db9877))
* **register:** a feature is never work to start and is flagged FEATURE-READY once its parts are done (T5201) ([c9cd341](https://github.com/teamrig/teamrig/commit/c9cd3411ba1a138c9b74f31a07fcba5103a4309c))
* **register:** a task may be a feature, set with --level feature on add and update (T5201) ([46c94a9](https://github.com/teamrig/teamrig/commit/46c94a95a6ac1eb0ac2a6935b9607922a2a730f9))
* **register:** an approval card names the commit the owner approves (T5900) ([2a78665](https://github.com/teamrig/teamrig/commit/2a78665a198d7eb83ce4d9104594d36ec920165a))
* **register:** any session may approve the GitHub answerer's own task (T3448) ([aade285](https://github.com/teamrig/teamrig/commit/aade2859e55c80f05e7939d20b59d60c7d89c08d))
* **register:** list prints a feature's parts under it and show gives each part's status (T5201) ([ea2e9f3](https://github.com/teamrig/teamrig/commit/ea2e9f36161229baa4cbcd8bf13646977f538f20))
* **register:** the Decided keeps the owner's answer in structured form (T5900) ([c0c9db2](https://github.com/teamrig/teamrig/commit/c0c9db215eef09a1eeb6723b71d8c6db534ce93b))
* **setup:** plan detaching a child team into a root team (T5469) ([6dcb5ef](https://github.com/teamrig/teamrig/commit/6dcb5ef2890b6a6c9ace6dc774aafa4f0fc40398))
* **ship:** repos.json lists teamrig-relay, so ship opens and merges its pull requests (T5879) ([cb7bb88](https://github.com/teamrig/teamrig/commit/cb7bb88ab39408f5dc7d84aea6226c11ddeaa62e))
* **ship:** the answerer clearance counts every host's repository paths sensitive (T3448) ([a5919e2](https://github.com/teamrig/teamrig/commit/a5919e21df3a0ddc63978449b4bb5adc05353ed6))
* **sync:** the answer clock times each thread by [replies.targetHours] (T5796) ([924a4df](https://github.com/teamrig/teamrig/commit/924a4df98d24d1564c8603b30468113dda1117ac))
* **sync:** the GitHub import reads its narrow scope, capped and held like Jira's (T5128) ([17a9edd](https://github.com/teamrig/teamrig/commit/17a9edd0feea07613b886f8f4786fca60c6226cb))
* **sync:** the response clock reads its post marks through the tracker port, plugin API 0.10.0 (T5796) ([dac3ba1](https://github.com/teamrig/teamrig/commit/dac3ba14245e3529307538dc98673d67a1d7aa66))
* **sync:** the response clocks live in the team's tracker-neutral replies file, format 2 (T5796) ([269a958](https://github.com/teamrig/teamrig/commit/269a9588ba00a1310f9575ff2d822045b341f643))
* **team-move:** a bundle manifest is read field by field, its file paths confined (T5950) ([ae5b8a8](https://github.com/teamrig/teamrig/commit/ae5b8a8ef5881c98b8c08b1c654f27cd9c7ee1ee))
* **team-move:** a secret refusal names the line it is on (T5950) ([8998cea](https://github.com/teamrig/teamrig/commit/8998cea0f47cd4a81573eebf9ef463d0badc4a2a))
* **team-move:** an import lists the audits, owner cards and approvals it leaves behind (T5950) ([124ea39](https://github.com/teamrig/teamrig/commit/124ea397d6296aa687f099536061ad6df6f71be9))
* **team-move:** an import plan checks the bundle against its manifest and places each team and token (T5950) ([088aa51](https://github.com/teamrig/teamrig/commit/088aa516a383f990dd96b9f7e461325e72073ab7))
* **team-move:** an import plans the detach of each team it makes a root team (T5950) ([40a0c17](https://github.com/teamrig/teamrig/commit/40a0c17c8240393e526dfb028e818e3fa29b88c0))
* **team-move:** an import reads each team config as this teamrig does and lists its owner-gated keys (T5950) ([e690b68](https://github.com/teamrig/teamrig/commit/e690b684db6a9809f4d78938eebab9a605add16e))
* **team-move:** one file inventory per team says which files are team data, private or machine state (T5937) ([9728e19](https://github.com/teamrig/teamrig/commit/9728e196c669a376ffd5d5749c58502ed98b79be))
* **team-move:** path tokens for a team move bundle (T5950) ([ab94625](https://github.com/teamrig/teamrig/commit/ab946255a4e3b9c6c09b31d762fcea1a71ae3c19))
* **team-move:** plan a team export with a dry run (T5950) ([c844948](https://github.com/teamrig/teamrig/commit/c844948e632fea7cb937954e855d89a0314413e6))
* **team-move:** the bundle manifest carries a format version from day one; a newer one is refused (T5938) ([4872068](https://github.com/teamrig/teamrig/commit/4872068b83873ed2319137a4f9d9b672ff8145bd)), closes [#2684](https://github.com/teamrig/teamrig/issues/2684) [#2618](https://github.com/teamrig/teamrig/issues/2618)
* **team:** team export prints the dry run of a team move's bundle (T5950) ([c5b6ae8](https://github.com/teamrig/teamrig/commit/c5b6ae83f7550d86c3af5b453f6bfa8a68b6ae69))
* **team:** team import prints the dry run of a team move's bundle (T5950) ([b296459](https://github.com/teamrig/teamrig/commit/b2964598dac2041df9cc20fee45d8a5284c29d3e))
* **ui:** teamrig ui no longer takes a UI folder from ui.path (T5129) ([6487ed2](https://github.com/teamrig/teamrig/commit/6487ed2998f029252fc29ef35e3bded8115bdd1b))
* **ui:** teamrig ui runs teamrig-pane 0.87.0's released UI, pinned by its sha256 (T5965) ([bb7c3dd](https://github.com/teamrig/teamrig/commit/bb7c3ddcef419ff8d48acb6172ed7168f0f1067f))


### Bug Fixes

* **budget:** start and the meeting agenda say the week is unmeasured on a host with no transcripts, not refused (T6018) ([17bc2f6](https://github.com/teamrig/teamrig/commit/17bc2f6fbf9879694c2d3cd6fe8c5c33ae123835))
* **config:** every config read takes ~ paths from the home folder, not only the CLI's (T5936) ([cd5060c](https://github.com/teamrig/teamrig/commit/cd5060cf2eabf7d3e06efc7b028b2a309f1c3b43))
* **config:** the config guard still refuses a session's write of the retired ui.path (T5129) ([c483e70](https://github.com/teamrig/teamrig/commit/c483e70a8af7cee5a2049c490b9522d93e08b1aa))
* **core:** the stamp, the plugin manifest and the config schema id name the org repository (T4444) ([37ef0d3](https://github.com/teamrig/teamrig/commit/37ef0d3fcf71c2eef8c591c416b77f0f5d1d240d))
* **hooks:** the install guard holds a Windows data stream to the file it is on (T5975) ([e6b029a](https://github.com/teamrig/teamrig/commit/e6b029aa56679d82c9e5a8b6dc05a265ed8e52aa))
* **hosts:** Codex declares AGENTS.md, AGENTS.override.md and .codex as repository globs (T3448) ([65c3f49](https://github.com/teamrig/teamrig/commit/65c3f49a8923aa2630a214131bba3d3002cdf55a))
* **jira:** a scoped token asks only the scopes of the calls teamrig signs (T5922) ([e82fd09](https://github.com/teamrig/teamrig/commit/e82fd090aa759ea79f0afd590c5658528dd75cb6))
* **jira:** a scoped token names the granular scopes Atlassian offers it (T5922) ([30ac49f](https://github.com/teamrig/teamrig/commit/30ac49fd27f074de14b24f0a2ac32b7157f2a605))
* **jira:** an edit-history read reason names no issue, so the TRUST line groups the failures (T5302) ([dabb962](https://github.com/teamrig/teamrig/commit/dabb9622ddc3a34033d893fc5685ff8f4f0b1b13))
* **kit:** an install that copies a damaged kept version again names the damage it repaired (T5844) ([726755c](https://github.com/teamrig/teamrig/commit/726755cf6ea1f175f00a56b033dcf21fd387dff7))
* **open:** a new tab runs launch through the small session launcher, so the CLI no longer stays resident (T5757) ([b37cce7](https://github.com/teamrig/teamrig/commit/b37cce7a51e23cdcb5321b91b332119f45d61d55))
* **open:** the session launcher's two starts are marked shown on purpose, as they run on the tab's console (T5757) ([bb34ed5](https://github.com/teamrig/teamrig/commit/bb34ed5cf06675b5efbd74cde40017e9179b0d79))
* **permissions:** team export stays off the read route until security reads it (T5950) ([5980f4e](https://github.com/teamrig/teamrig/commit/5980f4ebd65b77438206c7962f059c6ed31d5530))
* **push-guard:** a command find -execdir or systemd-run starts in a folder of its own runs in an unknown folder ([b79e59d](https://github.com/teamrig/teamrig/commit/b79e59d97a0aafe1d143abd776d4ac721834cc2e))
* **push-guard:** an xargs script that holds the replace string reads its commands from stdin ([68cd6be](https://github.com/teamrig/teamrig/commit/68cd6beff2c4c863ba13a50df69b82f40fee7a5d))
* **push-guard:** read launcher and wrapper options by each program's own option table ([2d59362](https://github.com/teamrig/teamrig/commit/2d5936231e8d057ec2fe03ca80fe1d05e5a53b32))
* **push-guard:** read the command su -c, flock, find -exec, trap, entr, tracers and namespace wrappers run ([578743d](https://github.com/teamrig/teamrig/commit/578743deeb9bdbcc5930ae4b20047ad983ea564c))
* **push-guard:** su and runuser take a leading - before the user ([4aa8a33](https://github.com/teamrig/teamrig/commit/4aa8a33f6b65e8c0e04cac1e35fa79f91972f27b))
* **register:** an owner's proof is judged against the register's own team, never one the caller names (T5910) ([2b9d96f](https://github.com/teamrig/teamrig/commit/2b9d96faefce4682a66a951567eaed99b7ce0cfa))
* **register:** no session records the owner's answer once an owner key is enrolled (T5910) ([e9f48ff](https://github.com/teamrig/teamrig/commit/e9f48ff228db683c73ca189e5052cb5cafd0dea2))
* **security:** the private report link names the org repository (T4444) ([b524b37](https://github.com/teamrig/teamrig/commit/b524b37d82ba82c98ebacf955a79fae50dfea63f))
* **ship:** a merge catches up a branch stacked on a parent that merged first from the parent's tip (T3343) ([b204044](https://github.com/teamrig/teamrig/commit/b204044192a58013e1551d542b7389df41fbef92))
* **ship:** an approved head stacked on a parent that merged first keeps its approval past the parent's work (T3343) ([3048548](https://github.com/teamrig/teamrig/commit/304854885dacdcf7eb5e5676f036dedce1f872ba))
* **ship:** an outside change is sensitive unless every path it touches is low-risk (T3448) ([096ec0b](https://github.com/teamrig/teamrig/commit/096ec0b7e9107c767dcd8915b5b33d040c0a56ac))
* **ship:** ship.ts merge replays a version-file commit that leaves the version as work (T5869) ([07c8465](https://github.com/teamrig/teamrig/commit/07c846572212d5e6e17ce11c6306a4c4bf174d34))
* **ship:** the answerer's low-risk default holds docs text and pictures only (T3448) ([cec1cc5](https://github.com/teamrig/teamrig/commit/cec1cc531f73aa111667b7e79b4dc56157ad2770))
* **ship:** the GitHub answerer merges its outside change alone unless it touches sensitive or others' files (T3448) ([edf18eb](https://github.com/teamrig/teamrig/commit/edf18ebf3c7c19f7eb989719aaf1b335fb6cb9c3))
* **sync:** the TRUST line puts a block's failed reads on one line, each reason once with its count (T5302) ([074a3b2](https://github.com/teamrig/teamrig/commit/074a3b235898bac59b9a0876ec51d391eeff1491))
* **team-move:** a bundle refuses two paths that differ only by Unicode form (T5950) ([d460b21](https://github.com/teamrig/teamrig/commit/d460b215412e0c94e39650253c273ff333619e64))
* **team-move:** the published documents and the publisher's lock stay on the machine (T5655) ([beefaf5](https://github.com/teamrig/teamrig/commit/beefaf56b1b4c5cdb758851c2b37d2e3d9fdbbc3))


### Performance Improvements

* **kit:** a session start syncs the kit launcher in the install's locked run, and takes no lock when it is current (T5842) ([67e2a86](https://github.com/teamrig/teamrig/commit/67e2a8697a21dc5112442db360cf1dc56bfcd43c))

## [0.513.0](https://github.com/teamrig/teamrig/compare/teamrig-v0.512.0...teamrig-v0.513.0) (2026-11-28)


### Features

* **core:** a random host id kept under the kit home names this machine to an owner's proof (T4758) ([2a911a9](https://github.com/teamrig/teamrig/commit/2a911a95acd2402674456ba29465d5609b876e60))
* **owner-proof:** a proof record names the act id that spent its nonce (T4758) ([faabfe4](https://github.com/teamrig/teamrig/commit/faabfe4246091b846b6920485510e1d6824f2ad9))
* **owner-proof:** an enrolled proof that cannot sign is turned down, never off (T4758) ([58f1185](https://github.com/teamrig/teamrig/commit/58f11852473adb4a1f26d6a03b7c4c92b42fe782))
* **owner-proof:** check a recorded proof again when its approved act runs (T4758) ([3de305c](https://github.com/teamrig/teamrig/commit/3de305c6438fd00905cb544d14d718b563c91f82))
* **owner-proof:** proveAct asks the owner's key to sign one act and verifies it at once (T4758) ([a12fcef](https://github.com/teamrig/teamrig/commit/a12fcefcf65f8e8631cb5fac32b6e0872d61126f))
* **owner-proof:** the nonce ledger records the register event that spent each nonce (T4758) ([a824f76](https://github.com/teamrig/teamrig/commit/a824f764c6b65b6755aa916be433bdd6dd2fbeb7))
* **owner-proof:** the proof record an owner's act keeps, read with no node: module (T4758) ([cfd6adf](https://github.com/teamrig/teamrig/commit/cfd6adff9224958e339e1e92b23300f7a716edad))
* **owner:** owner decide asks the owner's enrolled key to sign the answer (T4758) ([173f5fe](https://github.com/teamrig/teamrig/commit/173f5fe3bc9f5fc2154dc6366c4afffd09217b40))
* **register:** a Decided keeps the owner's signed proof of it (T4758) ([56ee07c](https://github.com/teamrig/teamrig/commit/56ee07c476e0cc75ed8a471ae7ad70113043aff3))
* **register:** the owner's Decided keeps a proof only when it was signed for that task and card (T4758) ([8282e08](https://github.com/teamrig/teamrig/commit/8282e086b2355e3747191df7156e4b4a21e8b397))
* **ship:** list a commit's pull_request runs held for approval (T5915) ([d32d258](https://github.com/teamrig/teamrig/commit/d32d2584d3c3e8b3ed76c5c1882b0c7f41549653))


### Bug Fixes

* **owner:** owner decide lower-cases the --read digest before the proof signs it (T5911) ([d25c88d](https://github.com/teamrig/teamrig/commit/d25c88d32792b6cf624d058a760e87e116cd5cf7))
* **register:** an owner's proof goes on a Decided only for this team's exact act (T5912) ([6d1c15e](https://github.com/teamrig/teamrig/commit/6d1c15e1d4d267c921edac496bc9ac198e4e6b8e))
* **ship:** merge --release pushes a head whose runs GitHub holds again, once (T5915) ([42e8344](https://github.com/teamrig/teamrig/commit/42e834455c29fea3a316106087163ad711699e8a))
* **ship:** push a held release head again, rebased with a new sha and the same diff (T5915) ([cb38b47](https://github.com/teamrig/teamrig/commit/cb38b4730fd9d86b735cf7554a8e3203ebf3fd0d))


### Performance Improvements

* **mod:** the needs-you hand asks again only when a file its answer read changed ([#2305](https://github.com/teamrig/teamrig/issues/2305)) ([2807cb7](https://github.com/teamrig/teamrig/commit/2807cb734c83207fdb8fa527a737581f50b53061))

## [0.512.0](https://github.com/teamrig/teamrig/compare/teamrig-v0.511.0...teamrig-v0.512.0) (2026-11-28)


### Features

* **acts:** an act log module keeps each team's write commands in state/acts.jsonl, archived after 30 days (T4813) ([9626f59](https://github.com/teamrig/teamrig/commit/9626f59db0a6245afeead2f764aa78efc0c4fda3))
* **check:** teamrig check flags HOOK-DRIFT when a host's hooks file or config left what setup hooks wrote (T5829) ([127362a](https://github.com/teamrig/teamrig/commit/127362aa8ed21550ca1026745373f42e008b7e62)), closes [#2617](https://github.com/teamrig/teamrig/issues/2617)
* **cli:** every write command, its refusals too, is logged as an act; a dry run is not (T4813) ([813e3a0](https://github.com/teamrig/teamrig/commit/813e3a0c3a4721e8337cd9e1fb5b009389eefce1))
* **cli:** teamrig ui ends its UI once a newer teamrig is current or its terminal is gone (T5813) ([bb78440](https://github.com/teamrig/teamrig/commit/bb78440b11974f9fab8a98862fa17370e2a6321e))
* **cli:** the CLI runtime carries folder signals, a fake for specs (T5758) ([a5948f2](https://github.com/teamrig/teamrig/commit/a5948f272d9810d514991287a7a3779fb4ccfa19))
* **config:** github.areaPaths names the paths each area label holds ([fd2e655](https://github.com/teamrig/teamrig/commit/fd2e655ea5477ebb7c2d9f43605361c47be96168))
* **config:** refresh.handoverWarnBytes sets the size past which a handover is called long (T2537) ([9865e16](https://github.com/teamrig/teamrig/commit/9865e1670eb0f55550fa87b0c708ed06f25a9842))
* **config:** the area map names every session owning an area of a repository (T3187) ([a708eb1](https://github.com/teamrig/teamrig/commit/a708eb123b96f61dbfdd1dd5713b8c8219db5d2b))
* **conformance:** a tracker-reads contract holds a tracker's issue read and search, bound by GitHub and Jira (T5554) ([81d65be](https://github.com/teamrig/teamrig/commit/81d65be17c4d4ed0de0bdd82d468b372e293a76c))
* **core:** a folder-signals port tells when anything in a folder changes (T5758) ([f12215a](https://github.com/teamrig/teamrig/commit/f12215aa15de2ae23f6daf8a70ed187bcd8843ce))
* **core:** record each folder a files read reaches, one entry per folder whatever its separators (T5758) ([7e40630](https://github.com/teamrig/teamrig/commit/7e406306f37bce2f0aed1d0a8893989489a46272))
* **doctor:** doctor reports a handover past refresh.handoverWarnBytes as handover-long (T2537) ([872227c](https://github.com/teamrig/teamrig/commit/872227c2646dfc5bb9e4d48f5b05e72c9fd295fb))
* **events:** an events follower ends itself once a newer teamrig is current (T5813) ([90b4370](https://github.com/teamrig/teamrig/commit/90b43703e6012a68cb4685d3b39a88275d54952f))
* **features:** tracker.issue-read and tracker.search name a tracker's reads (T5554) ([5c57b2d](https://github.com/teamrig/teamrig/commit/5c57b2dcd42107f037b82b18457e223b33769c8f))
* **github:** plan an outside pull request's intake from the paths it changes ([8689b40](https://github.com/teamrig/teamrig/commit/8689b402d704dc1c5aa3f64e86d0ef554f14951b))
* **github:** read one page of a pull request's changed paths ([0598e8a](https://github.com/teamrig/teamrig/commit/0598e8afbe96eafa10f4dfa10c2ce32a3775d5cc))
* **hooks:** combine the replies of guards run on one call into one, as a host combines separate hooks (T5553) ([6a54461](https://github.com/teamrig/teamrig/commit/6a54461381711deb774e4cf4c043f1e34864aa32))
* **hooks:** hook after runs a tool call's PostToolUse hooks in one process (T5821) ([a0bddfd](https://github.com/teamrig/teamrig/commit/a0bddfdfea4703fcaf626dcfe4212cd22602afb4))
* **hooks:** hook guards also runs picker-guard, readonly-allow and route-allow (T5821) ([3f77b75](https://github.com/teamrig/teamrig/commit/3f77b756267c595f54db94e0f7643f49d711ba51))
* **hooks:** hook guards runs the named guards on one call in one process (T5553) ([37ffc12](https://github.com/teamrig/teamrig/commit/37ffc123037a2baba7b20d0e7a59cba48a312c45))
* **hooks:** one PostToolUse process per tool call beside tool-end (T5821) ([06b8da7](https://github.com/teamrig/teamrig/commit/06b8da71cf1864c16316e77b8e86bde25cb154cf))
* **hooks:** one PreToolUse process on a shell call runs every guard and allow (T5821) ([b5a7e1b](https://github.com/teamrig/teamrig/commit/b5a7e1bfb888bf8d533ebcb0c3be02316bcab18f))
* **hooks:** session hooks start the old-version sweep once the kit is current (T5813) ([c4e530c](https://github.com/teamrig/teamrig/commit/c4e530c2787b02c495f8e3d3209dafe6684b3615))
* **hooks:** the fail-closed guard runner accepts a set of guards (T5553) ([45f96d1](https://github.com/teamrig/teamrig/commit/45f96d12a0a9c253c127c2ec47621c35c4d8d99d))
* **hooks:** the install guard keeps each Codex &lt;name&gt;.config.toml profile (T5542) ([b394f70](https://github.com/teamrig/teamrig/commit/b394f7013bf7677a632bbe7988c5d1e6f2a48358))
* **issues:** issue assign lets the logins in github.designAssignees take a design issue before it is agreed ([f08ea7c](https://github.com/teamrig/teamrig/commit/f08ea7cc9d2c573c479e8b7f822e305b041925b4))
* **issue:** teamrig issue intake asks each area owner of an outside pull request ([a9a7ccc](https://github.com/teamrig/teamrig/commit/a9a7ccc52da4caa206d44292e00f82d12d7626e0))
* **kit:** kit changes and the session-start self-install keep the install marked (T5828) ([17a8b0c](https://github.com/teamrig/teamrig/commit/17a8b0c59e06474b3b109c1157a01b58bffbb36e))
* **kit:** mark the teamrig install read-only between locked kit changes (T5828) ([34355d8](https://github.com/teamrig/teamrig/commit/34355d807aa008af0c626d90bc271087b55419ed))
* **kit:** plan and end the sweep of an older version's watchers and UIs, each with its tree (T5813) ([09ca98a](https://github.com/teamrig/teamrig/commit/09ca98a03686e96425a7892e6d5310865949e696))
* **kit:** teamrig kit sweep ends the old versions' events and ui processes (T5813) ([bc9445f](https://github.com/teamrig/teamrig/commit/bc9445f1945a65674f56d272314b7ca26b3ffada))
* **kit:** tell the events watchers and UIs an older teamrig version runs, by entry path and version (T5813) ([78d00cf](https://github.com/teamrig/teamrig/commit/78d00cfb8cb39ddbbad686c9b82c2f51f0cb2de0))
* **owner-proof:** owner.proof refuses an RSA pin under 2048 bits (T5792) ([5ed48a5](https://github.com/teamrig/teamrig/commit/5ed48a5a7951b237ce625354dabb5ebd14209795))
* **plugin-api:** a pull request's changed files are an optional code host capability, codehost.pull-files (T3187) ([35f07af](https://github.com/teamrig/teamrig/commit/35f07afcd0683f9bf56f5faf9d4828d40e6839b7))
* **refresh:** a handover past refresh.handoverWarnBytes is told to move procedures into skills (T2537) ([182a1f5](https://github.com/teamrig/teamrig/commit/182a1f5fdfd4b492364e33bdd7e4a2b76de018f0))
* **ship:** read a pull request note's reach and its plugin carrier (T3417) ([f30263b](https://github.com/teamrig/teamrig/commit/f30263b4993523bcd1304571225df1ff5978e3b8)), closes [#1402](https://github.com/teamrig/teamrig/issues/1402)
* **ship:** ship.ts pr and merge refuse a note whose reach is unclear (T3417) ([42dfb51](https://github.com/teamrig/teamrig/commit/42dfb518da898622c96aaf6ff6012d663d29248d)), closes [#1402](https://github.com/teamrig/teamrig/issues/1402)


### Bug Fixes

* **acts:** the act log redacts the words joined too and keeps an encoded value by its length (T4813) ([4ed042c](https://github.com/teamrig/teamrig/commit/4ed042c90c5c720b82b5fb9e0a569ee6df2659f7))
* **ci:** the fresh-install run lifts the kit home's install mark before it removes its scratch home (T5828) ([a23d419](https://github.com/teamrig/teamrig/commit/a23d4197045cbbc1f0143a08777d2554d375ebe0)), closes [#2639](https://github.com/teamrig/teamrig/issues/2639)
* **events:** an idle watcher looks at its files only when a watched folder signals, else every 30 s (T5758) ([b709efd](https://github.com/teamrig/teamrig/commit/b709efd96cd68295b32886ac6bdb88ffb11c1ec7))
* **github:** each area review's title names its owner, so the register takes them all ([66ca7a7](https://github.com/teamrig/teamrig/commit/66ca7a7e8f134f1d12665f5993193699cfd9e02f))
* **github:** the issue watch runs from node's folder, never inside the team home (T5882) ([764d92e](https://github.com/teamrig/teamrig/commit/764d92ed0d21bcd35afa6995a4967ddb6036fbb0))
* **hooks:** the exec guard reads a call through an unknown program to hook guards as a teamrig hook (T5553) ([d1cf5d5](https://github.com/teamrig/teamrig/commit/d1cf5d5824f5bf73b570e4a02f2cb097686caa58))
* **hooks:** the gh guard reads teamrig issue intake as teamrig's, like every issue command (T3187) ([a42b013](https://github.com/teamrig/teamrig/commit/a42b0133fb744e6ec6bc7a09759c5546b282c19b))
* **intake:** ask the security review whenever the read could not see every file ([6f20a20](https://github.com/teamrig/teamrig/commit/6f20a2082e22e22a79ba110666c57dc4dc2f5a72))
* **intake:** route a renamed file by its earlier path too ([056c1bc](https://github.com/teamrig/teamrig/commit/056c1bca59118e5cce8b7d0c3a225c1a760786b9))
* **issue:** an intake again after a dropped reply keeps its open reviews ([71427ab](https://github.com/teamrig/teamrig/commit/71427abcf3df0570461ec8db1bfa0d413e90551b))
* **kit:** a Windows lift takes away only the mark's own deny rights, keeping the person's own deny entries (T5828) ([549dd70](https://github.com/teamrig/teamrig/commit/549dd705c5a7f0165af17708d3c8e411453c0430))
* **kit:** the old-version sweep runs from node's folder, never inside the kit home (T5882) ([df31286](https://github.com/teamrig/teamrig/commit/df312863675d79655870ebdda443dffc0c52f674))
* **queue:** the log header and ledger name the folder a step's leading cd moves to (T5550) ([1ce3308](https://github.com/teamrig/teamrig/commit/1ce33085e0e19154f3811dd36b7da4be65255585))
* **skills:** skills step prints the running host's text of a host step, not the default host's (T5862) ([77a0299](https://github.com/teamrig/teamrig/commit/77a0299cf28191789dacefda7549a9a3814c3b54))
* **sync:** a held-back issue body names the tracker to read it on, not GitHub for every one (T5301) ([8df4f9d](https://github.com/teamrig/teamrig/commit/8df4f9daf41a3938c0d1362f73a5d3fa56ee1daf))
* **ui:** teamrig ui from a session's shell opens a new tab in Windows Terminal, never a split of the focused tab (T5831) ([5c2369a](https://github.com/teamrig/teamrig/commit/5c2369a81fd1afdee9dddb96b2d7cf5c0466b3b4))
* **ui:** teamrig ui with no terminal is refused when no split or window opens (T5760) ([64bcbf3](https://github.com/teamrig/teamrig/commit/64bcbf3bb2a43a514ba1947e2280bbb549ce07ae)), closes [#2611](https://github.com/teamrig/teamrig/issues/2611)


### Performance Improvements

* **hooks:** a Bash call starts 2 guard processes, not 9: hooks.json runs its guards as one set (T5553) ([44a4b37](https://github.com/teamrig/teamrig/commit/44a4b3751d0c75810748a619ea3fbc7ae96756a6))

## [0.511.0](https://github.com/teamrig/teamrig/compare/teamrig-v0.510.0...teamrig-v0.511.0) (2026-11-27)


### Features

* **cli:** add redact-exec command to redact shell output ([27fc926](https://github.com/teamrig/teamrig/commit/27fc92626a481507c7211c55202ddbc3d3e4fb69))
* **cli:** file rotations, preserve exit code, and add --shell/--encoded-command to redact-exec ([a4f5786](https://github.com/teamrig/teamrig/commit/a4f5786486424bc731ca04f294e2784c4b037d5f))
* **cli:** issue reopen reopens an issue or pull request of the team's repositories (T5612) ([2686620](https://github.com/teamrig/teamrig/commit/268662010e63d2193734a79c3597631329dd052a))
* **codex-cli:** record the six rows the live Windows run of 2026-11-24 proved (T5559) ([de0a993](https://github.com/teamrig/teamrig/commit/de0a9936e0de63e59ef639ea1e2b802a3b0e00e0))
* **codex:** Codex CLI's declaration names its product's own words for the provider-word check (T5118) ([1d8e665](https://github.com/teamrig/teamrig/commit/1d8e6653dcead83434c9bf9641703bd2099c427b)), closes [#2311](https://github.com/teamrig/teamrig/issues/2311)
* **config:** a person's own user.json sets their levels.names (T5205) ([96cb525](https://github.com/teamrig/teamrig/commit/96cb5256e8c9b5a3fa67e227893277690119bae4))
* **config:** owner.proof names the owner's signing gesture, a challenge's life and the pinned keys (T4758) ([3be665f](https://github.com/teamrig/teamrig/commit/3be665f596901cbcbdd025ea24b435d22f60f062))
* **config:** the team config names each level of work with levels.names (T5205) ([26893c9](https://github.com/teamrig/teamrig/commit/26893c9e244ae9a89182884cae9d30c1d1f5d0ae))
* **core:** one time scale for the wall-clock limits on child programs (T5545) ([e0e55dd](https://github.com/teamrig/teamrig/commit/e0e55dd4b0c5af0b4f4c0eba00a10d4ab9c6318b))
* **github:** GitHub's state opens in its own connector folder, moving what an older teamrig left (T5114) ([6eaddf2](https://github.com/teamrig/teamrig/commit/6eaddf20c55890771a48f6b244192f2e612b3e36))
* **hosts:** a hook event carries the permission mode its host reported (T5082) ([b58ead8](https://github.com/teamrig/teamrig/commit/b58ead84fb5cf7bbaba9a485111935c79667ca2e))
* **hosts:** a host-reported fact kept apart from what teamrig asked for, and the permission mode under teamrig's names (T5082) ([be47e48](https://github.com/teamrig/teamrig/commit/be47e4870ff9c5316dde506e62ad214d7ecab90a))
* **install:** the one-file install leaves the PATH to kit install, with no hand step (T5734) ([68b2a6a](https://github.com/teamrig/teamrig/commit/68b2a6a79b46b90a9931331329cafa87e7bd4a0f))
* **issues:** trackers reopen an issue or pull request, in plugin API 0.7.0 (T5612) ([8d8c4c5](https://github.com/teamrig/teamrig/commit/8d8c4c58bc0ff35fe2b165f98cac1a35fbf78a98))
* **kit:** check a release's integrity list attestation with gh attestation verify (T5278) ([a5e2692](https://github.com/teamrig/teamrig/commit/a5e2692afb24c021588810c6e92306fcdf834ae6))
* **kit:** kit install puts teamrig on the user's PATH as a session start does (T5734) ([8a8758c](https://github.com/teamrig/teamrig/commit/8a8758cb83066c738499fc48418c7b7e15b7777c))
* **kit:** kit update checks the release's attestation with gh before it installs (T5278) ([290a270](https://github.com/teamrig/teamrig/commit/290a27054fdc5ea5bf0973a3e422ac5a03bf7ce3))
* **owner-proof:** a nonce ledger that issues, spends once and prunes challenge nonces (T4758) ([53715be](https://github.com/teamrig/teamrig/commit/53715be277850e9f3274210a649ad418760df606))
* **owner-proof:** RFC 8785 canonical JSON for the owner's signed challenge (T4758) ([a3f8228](https://github.com/teamrig/teamrig/commit/a3f8228cc1f988d9fdace6882fcac07461bf2609))
* **owner-proof:** the challenge an owner's key signs for one owner-only act (T4758) ([1762185](https://github.com/teamrig/teamrig/commit/1762185215743350fce1011d32b5e2b60479b71e))
* **owner-proof:** the owner-proof port, its fake and the contract every adapter passes (T4758) ([4f6e134](https://github.com/teamrig/teamrig/commit/4f6e13435ac8d3b53892af4961f6566a0a948468))
* **owner-proof:** the team's nonce ledger file, read and written under a lock, refusing a damaged file (T4758) ([837d7b7](https://github.com/teamrig/teamrig/commit/837d7b7443b6281edd682ea31d7360a310ab534d))
* **owner-proof:** verify an owner's signature against the pinned key and its algorithm (T4758) ([6e702b0](https://github.com/teamrig/teamrig/commit/6e702b01d23e4426e34231a3ab249cf48aac275e))
* **plugin-api:** map each host port to the parity rows it serves, and find a built port all of whose rows say unsupported (T5559) ([1e9ec01](https://github.com/teamrig/teamrig/commit/1e9ec014b7c271ca4b60cf75fffe51ecd1dd5383))
* **register:** a level names module with seven tracker presets (T5205) ([9a1017a](https://github.com/teamrig/teamrig/commit/9a1017a8bcccc2e929cb63587aef8808f272b736))
* **steps:** host.hooks-file and host.skills-folder say where a host's own setup files are (T5728) ([fd43dd1](https://github.com/teamrig/teamrig/commit/fd43dd136ed2c851db1069014e379796f911be99)), closes [#2311](https://github.com/teamrig/teamrig/issues/2311)
* **terminal:** a split request on the terminal protocol (T5236) ([f378d0d](https://github.com/teamrig/teamrig/commit/f378d0df7666a600f094881138cf4bee57b5c285))
* **ui:** teamrig ui runs teamrig-pane 0.86.0's released UI, pinned by its sha256 (T5818) ([a58ba58](https://github.com/teamrig/teamrig/commit/a58ba580df8de990635842ddec2ce86b4fd59482))
* **ui:** teamrig ui runs the teams' idle passes while it is up (T5634) ([7743a56](https://github.com/teamrig/teamrig/commit/7743a5676e4b8f3544ff490c785c75bad64c9831))


### Bug Fixes

* **antigravity:** report bare command(*) allow rule as bypass ([d2c5f4d](https://github.com/teamrig/teamrig/commit/d2c5f4d367339ccf4bbecff6faf1cb4d68238e2e))
* **ci:** a coverage file a test's child leaves cut short is dropped, not the run's whole report (T5551) ([8bbd2d1](https://github.com/teamrig/teamrig/commit/8bbd2d11709cf9328875e9b2c82577d78f7f04fd))
* **ci:** the check sets a time scale of 4 for the specs and the dist smoke (T5545) ([b0056a3](https://github.com/teamrig/teamrig/commit/b0056a364b2ac78cf29c42bbdf8fb8c33904fc06))
* **cli:** keep ExitCode narrow, gate dynamic --shell, and prove config order ([a107d44](https://github.com/teamrig/teamrig/commit/a107d4433c2718907e81366b054973106325352c))
* **cli:** owner, inbox --from and settings-writer refusals say where an agent runs them (T4989) ([170027a](https://github.com/teamrig/teamrig/commit/170027a0355cd989a8fcca17a0fcd6c08f0623ed))
* **codex-cli:** claim only what the bound usage and launcher contracts hold (T5559) ([7e1b65e](https://github.com/teamrig/teamrig/commit/7e1b65eeacacc1fb71fc900f1281e7c6c3b73c26))
* **codex-cli:** declare the rows its built ports serve, supported with no proofs or partial (T5559) ([b7b21d8](https://github.com/teamrig/teamrig/commit/b7b21d87fc8accc946b9b0a7f791d13b0c6318ef))
* **codex-cli:** read an inline table as open past a nested close, a quoted brace or a comment (T5362) ([bbd0763](https://github.com/teamrig/teamrig/commit/bbd0763832daf557a9f90f946a09244edbd775ed))
* **codex-cli:** setup hooks refuses an inline table that spans lines under the profiles (T5362) ([b955977](https://github.com/teamrig/teamrig/commit/b955977f4ba9ee27f1f94741fdae3751b555a177))
* **conformance:** the permission-mode contract binds through the hooks port, and Codex CLI binds it (T5082) ([193b8f3](https://github.com/teamrig/teamrig/commit/193b8f3f917bc10276b28c1889f311fc96dad2ec))
* **core:** the kit's git runs take the time scale on their limit (T5545) ([69b6650](https://github.com/teamrig/teamrig/commit/69b6650ab4e681c9c83b9b77a8bee4fe39ad6fd7))
* **delivery:** a queued step that exits by itself ends what it left running ([#1492](https://github.com/teamrig/teamrig/issues/1492)) ([b053f4e](https://github.com/teamrig/teamrig/commit/b053f4e307fe2c628b35bc6e562a96185d814dd0))
* **delivery:** the orphan sweep leaves alone what a later holder of the root's id started ([#1492](https://github.com/teamrig/teamrig/issues/1492)) ([677ed31](https://github.com/teamrig/teamrig/commit/677ed3131db287bd7ecb73746b74cf3435946ac0))
* **github:** ci rerun reads the run again after an odd gh failure, so it says whether GitHub re-ran it (T5610) ([8fff260](https://github.com/teamrig/teamrig/commit/8fff260d07a0b25361057895c8a6de55c330ed59))
* **github:** the open issue list reads up to 5000 issues, so a repository past 500 open issues keeps its newest ones in the sync and the status push (T4949) ([d099333](https://github.com/teamrig/teamrig/commit/d099333e5196702ec6d1832093d59c6615bddf47)), closes [#2191](https://github.com/teamrig/teamrig/issues/2191)
* **github:** the status push names an issue missing from a cut-short open list as maybe open past the cap, not closed (T5451) ([ed1f733](https://github.com/teamrig/teamrig/commit/ed1f733a0bbc48562300e620149e69924167dc13))
* **hooks:** a guard hook refuses an input its host named the event of but cannot read (T5574) ([5be059b](https://github.com/teamrig/teamrig/commit/5be059baa0c99e6cffdc028cafac46b79b6814b9))
* **hooks:** a hook run on a host the team does not list says once what to add, not every hook failed (T5735) ([849c46d](https://github.com/teamrig/teamrig/commit/849c46d75a973c165ded926aaa5ff55e1d9703b1))
* **hooks:** hand-trace exits 0 when its append fails, as its doc says ([#1820](https://github.com/teamrig/teamrig/issues/1820)) ([3980bec](https://github.com/teamrig/teamrig/commit/3980becbe380ea54ead88dcdb613e36a988f563b))
* **hosts:** a host may answer it has no place for a path, and every caller handles it (T5582) ([efccf0e](https://github.com/teamrig/teamrig/commit/efccf0ecd1849e67c015f2a1213e6751b0ed0a41)), closes [#2498](https://github.com/teamrig/teamrig/issues/2498)
* **hosts:** hook event literals carry both the permission mode and hostPrompt after the rebase (T5082) ([50c65aa](https://github.com/teamrig/teamrig/commit/50c65aa4b469ee2b5f6703a68b96072335f5eea7))
* **hosts:** the Antigravity CLI paths answer unknown for the places it does not keep (T5582) ([9e080ab](https://github.com/teamrig/teamrig/commit/9e080ab4eda1b041cd8ac3777587908702902d30)), closes [#2498](https://github.com/teamrig/teamrig/issues/2498)
* **kit:** kit update takes exactly one verified subject and only SLSA build provenance (T5278) ([1d09e7e](https://github.com/teamrig/teamrig/commit/1d09e7ef24ba18518f23f90c25b8f76597300454))
* **kit:** launchers run the kit launcher on any AI CLI, else the Claude Code plugin's CLI (T5138) ([8e3223c](https://github.com/teamrig/teamrig/commit/8e3223c38ef158e2435a37375c6c9725f4132ff5)), closes [#2322](https://github.com/teamrig/teamrig/issues/2322)
* **meeting:** the spotlight reads the met session's own terminal, not the team's (T5716) ([e44b9a3](https://github.com/teamrig/teamrig/commit/e44b9a3fc4492a156732e071cbed636a155c9c4e))
* **mod:** the hand watch keeps at most four unsettled ticks per hand ([#1817](https://github.com/teamrig/teamrig/issues/1817)) ([8d8962f](https://github.com/teamrig/teamrig/commit/8d8962f1c74ab5ae018b92b1f78452a9ffc9d966))
* **open:** a session opens in the host its last start names, not the caller's (T5061) ([b563a52](https://github.com/teamrig/teamrig/commit/b563a52739f041e3274a9d85d085185d5b08ccbc))
* **open:** a tab shell counts as a session's only when its line names a host's program as a whole word (T5010) ([c34a45c](https://github.com/teamrig/teamrig/commit/c34a45c5a990467963c512b056b5105b45ba33d2))
* **owner-proof:** a proof's times fail closed: ISO UTC only, expiry after issue, refused in the verifier too (T4758) ([a076e99](https://github.com/teamrig/teamrig/commit/a076e992afb2a30e3f995539e6bfd08207fea155))
* **owner-proof:** the config checks a pinned key's kind with no node: module, so the read side stays Node-free (T4758) ([df9e2e5](https://github.com/teamrig/teamrig/commit/df9e2e5ef4dc6492857a093a90114b756aa10f06))
* **plugin-api:** map the skills-folder port to its row, and Codex CLI's skills row is partial (T5559) ([314356b](https://github.com/teamrig/teamrig/commit/314356bdeada5abcb849b59bdf3c5a9528db6069))
* **push-guard:** gate any dynamic word before -- in redact-exec ([ec265c8](https://github.com/teamrig/teamrig/commit/ec265c85f9f119136bbfcceed10184bcf7c91a70))
* **push-guard:** harden --encoded-command with -- and multi-word --shell ([30962ae](https://github.com/teamrig/teamrig/commit/30962ae869e422a2337daf645187a55904a75721))
* **push-guard:** the guard's state reads take the time scale on their limit (T5545) ([be12ace](https://github.com/teamrig/teamrig/commit/be12ace57c5205e5eea4f5fe53b98f3a8ed5371e))
* **queue:** scale the memory floor and the small reserve to a small host (T5676) ([67711de](https://github.com/teamrig/teamrig/commit/67711deb7b949b7575ad55400340cf3fd4c1dd39))
* **read:** the sessions document names each session's own host (T5061) ([6ee6034](https://github.com/teamrig/teamrig/commit/6ee6034e3f445fe3bd5475db0666b5ae20ddb85b))
* **refresh:** a claimed /clear counts once the new session took the refresh ([#1819](https://github.com/teamrig/teamrig/issues/1819)) ([a651541](https://github.com/teamrig/teamrig/commit/a651541366ffe668092994c54a2a7ec5a685fa13))
* **register:** a read that skips its snapshot names the snapshot and why, not an unreadable line of the log (T5787) ([08c7b3a](https://github.com/teamrig/teamrig/commit/08c7b3ac1cb85e4b28142d76954b6cb58a8bdd57))
* **register:** a task line written before inProgressMs existed reads as none spent, so its snapshot stays usable (T5787) ([858b9d2](https://github.com/teamrig/teamrig/commit/858b9d2bf20f0ba44ba91977cea29d78e6dc77f6))
* **register:** the youtrack preset holds YouTrack's own level words; teamrig's neutral set is the default preset (T5205) ([36c6e7a](https://github.com/teamrig/teamrig/commit/36c6e7a499e579098bb6b7f3ce8860b9abef6f6d))
* **setup:** setup hooks refuses --yes while the team's hosts lacks the host its lines name (T5354) ([6759b16](https://github.com/teamrig/teamrig/commit/6759b16a7eaca19ec941102a304685b71ab8904a))
* **ship:** repos.json merges teamrig through the merge queue its main ruleset requires (T5460) ([482273a](https://github.com/teamrig/teamrig/commit/482273af9e076bdc4b33c83a853fbc7473739913)), closes [#2153](https://github.com/teamrig/teamrig/issues/2153)
* **ship:** repos.json takes teamrig off the merge queue, which meets main review's last-push approval (T5745) ([3f7f27b](https://github.com/teamrig/teamrig/commit/3f7f27b22d027c3280686cce5f3318f2b1afa616)), closes [#2153](https://github.com/teamrig/teamrig/issues/2153)


### Performance Improvements

* **read:** plan's revision stamps the week summary, not every status line snapshot (T5755) ([abf9953](https://github.com/teamrig/teamrig/commit/abf9953feb8f9587cc9b092af57b6e59ccc8c75f))

## [0.510.0](https://github.com/teamrig/teamrig/compare/teamrig-v0.509.0...teamrig-v0.510.0) (2026-11-26)


### Features

* **antigravity:** implement permissions port for deny lines and allow rules ([300ca75](https://github.com/teamrig/teamrig/commit/300ca759616b3457699d630f262ed758229a31c2))
* **antigravity:** wire userHooks port and record live hooks-file proof ([9bc03c1](https://github.com/teamrig/teamrig/commit/9bc03c1fca94b20ae85f374d05436b8154381655))
* **automode:** a delivery line names every session of the team and the config's repositories (T5338) ([1e0cc28](https://github.com/teamrig/teamrig/commit/1e0cc2883b7b25f62cf2ae371b15bac95812b3bc))
* **budget:** a home's fixed part of the account week (T5468) ([d42dbcc](https://github.com/teamrig/teamrig/commit/d42dbcc78f39bb0a56a4094e8f59d974b976a49b))
* **budget:** a snapshot of the plan's reading a session's transcript told (T5060) ([2fe7c2a](https://github.com/teamrig/teamrig/commit/2fe7c2a9e86756b08e443a56ad2f27bb30af7915))
* **budget:** pin the week's rate to budget.weeklyLimitW (T5468) ([cf47ca4](https://github.com/teamrig/teamrig/commit/cf47ca4fb3366033128da3c465e9d3f91ff99841))
* **build:** the integrity list covers the plugin's package.json (T5278) ([59b87a7](https://github.com/teamrig/teamrig/commit/59b87a7992648f114751f8c98d3d53836dd6d0dd))
* **check:** AUTOMODE-STALE flags a team's auto mode lines that differ from what install writes now (T5338) ([7dbe0b2](https://github.com/teamrig/teamrig/commit/7dbe0b23f27a114dc15f5581e5c077ccc6898f18))
* **check:** OVER-CAP tells the lead a team is past open.headroom.maxTabs (T5479) ([821ed5f](https://github.com/teamrig/teamrig/commit/821ed5fe4fc4b66fa9f8e3de65001b574a81ccec))
* **ci:** suite-cli.ts runs npm test's suite a test file a core, or one shard of it (T5027) ([de5a712](https://github.com/teamrig/teamrig/commit/de5a712a12ef99caec979f59deddc05539be9fe1))
* **cli:** a tab opened with --host launches its session in that host (T5006) ([e44a3dc](https://github.com/teamrig/teamrig/commit/e44a3dcba37dbd079aa2c644c9cb601e39558983))
* **cli:** teamrig conformance terminal checks an outside terminal host against the terminal contract (T4981) ([a0f701c](https://github.com/teamrig/teamrig/commit/a0f701ccc284047be9aeb4866c192d1d40a1ca64))
* **close:** a team past open.headroom.maxTabs closes its lowest-ranked sessions with work (T5479) ([a055475](https://github.com/teamrig/teamrig/commit/a055475b0c852d519fbc1ddddc888285df065aa9))
* **codex-cli:** setup hooks writes Codex lines that run the kit launcher, never a plugin folder (T5278) ([e53b167](https://github.com/teamrig/teamrig/commit/e53b167a0557d712e4d6d28ec14923671b56ee1a))
* **codex:** a TOML edit that turns a boolean key off only where a file already sets it (T5539) ([47092e7](https://github.com/teamrig/teamrig/commit/47092e77bad87da43360b7e1fb696b87d9e1ff15))
* **codex:** price a Codex CLI call with its own token weights (T5060) ([603ba8e](https://github.com/teamrig/teamrig/commit/603ba8e042891c23ad25908940e6ff769830ee2c))
* **codex:** read the token_count events of a Codex rollout (T5060) ([ac290c7](https://github.com/teamrig/teamrig/commit/ac290c7cb8d6887d1fdf3d6d1c7fc0bf8a79cb10))
* **codex:** setup hooks turns tty shells off in each &lt;name&gt;.config.toml profile (T5539) ([00abadf](https://github.com/teamrig/teamrig/commit/00abadfe867a11d53569e5a52d51568c37cff3c2))
* **codex:** the session launcher reads the restriction a session runs under from its rollout (T5089) ([4e3d254](https://github.com/teamrig/teamrig/commit/4e3d254aff824fef223bc4cae444ecf5ee9b1b1b))
* **codex:** the usage meter reads the plan's windows from a rollout's tail (T5060) ([c4dd83c](https://github.com/teamrig/teamrig/commit/c4dd83c0b35be94bbfc71c6cc20d5d5473563f90))
* **config:** config get --team reads another team of the tree ([#1513](https://github.com/teamrig/teamrig/issues/1513)) ([7496ebe](https://github.com/teamrig/teamrig/commit/7496ebe726ea2a82e285cfd17e235ec0624ec69e))
* **config:** team.detached records the tree a team left: its first id and the ids it waited on (T5469) ([e90a829](https://github.com/teamrig/teamrig/commit/e90a8294ebc7b4a1d09dd465755ff4360be3873d))
* **conformance:** a tracker contract every connector's tracker is held to (T5115) ([5ceaa3b](https://github.com/teamrig/teamrig/commit/5ceaa3b5af6b2dd24fd5bfddba5e64b8957a2e9b))
* **conformance:** teamrig conformance client builds a scripted team for a UI client's tests (T4982) ([35cb53c](https://github.com/teamrig/teamrig/commit/35cb53c7ee09ca89e4578872930a018a3bce985a))
* **conformance:** the kit runs the terminal contract on a pinned outside program, a new kit world per case (T4981) ([ac95966](https://github.com/teamrig/teamrig/commit/ac9596614cabd2a1a3d88f0a6c7726d5afa16be4))
* **hooks:** a turn end in a host with no tab mod runs the team's idle pass (T5059) ([63105d9](https://github.com/teamrig/teamrig/commit/63105d9ff5d5440488c88609ca5360e1a7f56291))
* **hooks:** a turn end saves the plan's reading a Codex rollout tells as the session's snapshot (T5060) ([cf9e594](https://github.com/teamrig/teamrig/commit/cf9e594c9c542d6b35d6c458c5d6bc59f39a8313))
* **hooks:** session start names the team's own broken parent or role (T5469) ([8c097d3](https://github.com/teamrig/teamrig/commit/8c097d35f367b92dd3098274c81be23fe7a6e4e3))
* **hooks:** the turn end and a resumed start tell the restriction a session runs under (T5089) ([cef6272](https://github.com/teamrig/teamrig/commit/cef6272301e3d6e11c97e6f353e17626b3982c3f))
* **hosts:** a host port names the person's skills folder (T5558) ([2f6be21](https://github.com/teamrig/teamrig/commit/2f6be218d718f81fac8500e27ff3c2ac306611db))
* **hosts:** a host whose lines run the kit launcher says how its handlers come out of the person's hooks file (T5278) ([b5c78f9](https://github.com/teamrig/teamrig/commit/b5c78f9d64f2987b816a6c9ee1974b509ad5df1a))
* **hosts:** Codex CLI wakes a running session through codex queue (T5059) ([e06d049](https://github.com/teamrig/teamrig/commit/e06d0490478e5f9837920a804007c6c7efb3e7c6))
* **install:** one host-neutral install-teamrig.ts clones the release and connects each --host (T5557) ([3d65455](https://github.com/teamrig/teamrig/commit/3d6545569f01b61c9f08d72cbe9788ba76757d0a))
* **install:** the install script puts its clone in the kit home before it connects a host (T5278) ([29f256c](https://github.com/teamrig/teamrig/commit/29f256c90c620ae11257f3f8ca88726a753bc3cb))
* **interface:** the served interface is 1.10, the minor that adds tasks paging (T5464) ([de2a2d2](https://github.com/teamrig/teamrig/commit/de2a2d241253477cd8757067e401ec244cebf7d4))
* **interface:** the tasks document serves one page of tasks under a byte budget (T5464) ([34a1776](https://github.com/teamrig/teamrig/commit/34a1776c7db6fa4f354156f1e85dcc201e018a0e))
* **issues:** an issue thread carries its title, read by GitHub and Jira (T4860) ([dc2c71a](https://github.com/teamrig/teamrig/commit/dc2c71a89eb534afa93cf6afd63b5f356a859df6))
* **issues:** issue open files an issue on a team repository with labels it already has (T4860) ([1c90a48](https://github.com/teamrig/teamrig/commit/1c90a4821d3b173f040cde218343860f0fa79686))
* **issues:** issue search and issue show read a tracker's issues by text and one by its number (T4860) ([d373759](https://github.com/teamrig/teamrig/commit/d37375925701d135d41d2984b39f388faaba8188))
* **issues:** trackers search their issues by text: GitHub and Jira, plugin API 0.3.0 (T4860) ([cf2020b](https://github.com/teamrig/teamrig/commit/cf2020bb5419e69cd8b2fbc14fd37502260e76ee))
* **jira:** a project counts as open to anyone until an unsigned read is turned away, holding the default inside back (T5012) ([524c47b](https://github.com/teamrig/teamrig/commit/524c47bd45ccf183a137372289fbdd0a4b9f187f))
* **jira:** connectors.jira.trust is parsed and checked, refusing accept and the matcher kinds not read yet (T5012) ([6823996](https://github.com/teamrig/teamrig/commit/682399619a8a4dd92eda919f245b858fce873a2b))
* **jira:** the tracker judges each listed issue by the trust rule, its reporter's account and who edited its text (T5012) ([c0d8a0f](https://github.com/teamrig/teamrig/commit/c0d8a0fc9d86a5ba943d649e4f1f8da5bf2b1e5c))
* **kit:** a launcher that checks the current kit version before it runs it (T5278) ([f340388](https://github.com/teamrig/teamrig/commit/f3403882f1f346e99ea1a87c2e934442bf6c1829))
* **kit:** a session start copies the running plugin into the kit home and names it current (T5278) ([b7047c3](https://github.com/teamrig/teamrig/commit/b7047c308c13c544856575b6872861871473939f))
* **kit:** find a channel's release by the tag at its branch head and clone it by that tag (T5278) ([982a114](https://github.com/teamrig/teamrig/commit/982a1147e5d8d837205396c87a7ce0dfe20d0368))
* **kit:** install a teamrig release into its own versions folder and name it current (T5278) ([9a285c6](https://github.com/teamrig/teamrig/commit/9a285c69231e4117e95a25d94c62edd8837687bb))
* **kit:** kit uninstall takes teamrig's hook lines out, then removes the kit home's install (T5278) ([8107515](https://github.com/teamrig/teamrig/commit/81075156230569243179cc3c156e999624b49a14))
* **kit:** kit update installs a channel's newest release by its tag (T5278) ([4a1c305](https://github.com/teamrig/teamrig/commit/4a1c3055905bccf95dc8445cccd3f746d820d1a2))
* **kit:** teamrig kit install copies a release clone into the kit home (T5278) ([f174e05](https://github.com/teamrig/teamrig/commit/f174e05c2b20b9ede7fbbbb6a362985c6cf3c769))
* **kit:** teamrig kit versions, use and prune (T5278) ([0d72df9](https://github.com/teamrig/teamrig/commit/0d72df95aed646dda24526a4456536707e7cdc62))
* **kit:** the CLI launchers on PATH start teamrig through the kit launcher, never a pinned plugin folder (T5278) ([afc13ed](https://github.com/teamrig/teamrig/commit/afc13ed65ee76fb1d171807904c8963934971bb1))
* **kit:** the kit launcher as a hook line names it, and why a kit home cannot run one yet (T5278) ([1e3d1dd](https://github.com/teamrig/teamrig/commit/1e3d1ddd48a7964990f8682e95515fadc0c15c55))
* **kit:** write the kit launcher the current version ships (T5278) ([fea2c00](https://github.com/teamrig/teamrig/commit/fea2c002a253dd226a9e2cd2123472c0fc189ba8))
* **open:** a focus on a headless session says how to watch it, and meetings and the needs-you band focus in the session's own terminal (T5093) ([b9da9ec](https://github.com/teamrig/teamrig/commit/b9da9ec3bbb88db6dad4c7b3c8456833f00017f5))
* **open:** a headless terminal runs a session with no window, as an opt-in (T5093) ([9466a41](https://github.com/teamrig/teamrig/commit/9466a4138791dd9cefbe6521d9f4f18235e00cee))
* **open:** a session opens and reopens in its own launch terminal, so one can run headless (T5093) ([d1882f7](https://github.com/teamrig/teamrig/commit/d1882f79a1635b6aac71e9b809441a4f3c8a9348))
* **open:** a team's open tabs cap, open.headroom.maxTabs (T5479) ([9998086](https://github.com/teamrig/teamrig/commit/9998086ed2a358d38712ae3eaeae72d8cbf1d4d1))
* **owner:** owner decide --read binds the answer to the card that was read ([#1517](https://github.com/teamrig/teamrig/issues/1517)) ([9a8dac5](https://github.com/teamrig/teamrig/commit/9a8dac5e930e016fc6435cd3e18613957883b3b3))
* **owner:** owner decide refuses a security card without its current verdict ([#1517](https://github.com/teamrig/teamrig/issues/1517)) ([2800b1a](https://github.com/teamrig/teamrig/commit/2800b1ac44fe2f897de630b506a88e4ae291da72))
* **ports:** a host's hook lines may run the kit launcher in place of the plugin folder (T5278) ([99dd604](https://github.com/teamrig/teamrig/commit/99dd604e5ab2f02061abc615ba7e6a6dcbe9bea9))
* **read:** teamrig read pages tasks with --max-bytes and --after (T5464) ([c5ad2da](https://github.com/teamrig/teamrig/commit/c5ad2daa9ca18614e9d03f66d8f77607af5361b7))
* **register:** a team that left a tree numbers its tasks from team.detached's first id (T5469) ([28f5eb1](https://github.com/teamrig/teamrig/commit/28f5eb1cae18b1caa1d80ea30f73cb95d78be132))
* **register:** a wait on a task of the tree a team left reads unknown, never finished (T5469) ([961ae37](https://github.com/teamrig/teamrig/commit/961ae378e116171297ccb7d9ac7a62c683a84b80))
* **register:** add --issue-later leaves a task's issue to the migrate role's holder (T5457) ([75ea2fc](https://github.com/teamrig/teamrig/commit/75ea2fcf72d8c4eb4808227fa09401605a769056))
* **restore:** a restored session reopens in the host it ran in (T5059) ([09a9423](https://github.com/teamrig/teamrig/commit/09a9423a7c2d26c0d3026755d33735d63152af43))
* **sessions:** a session's record keeps the host it runs in (T5059) ([05ac9eb](https://github.com/teamrig/teamrig/commit/05ac9ebb3fb0666e2d974ae4bd7f0893672e9de2))
* **setup:** setup hooks previews kit launcher lines before the kit home can run them (T5278) ([0835fa9](https://github.com/teamrig/teamrig/commit/0835fa97e16e40b4ee732e21d14c7bd30fc77562))
* **setup:** setup skills copies teamrig's skills into Codex's skills folder (T5558) ([aad4aae](https://github.com/teamrig/teamrig/commit/aad4aaeb5124422fd9f172a93de8d6f0cfd83361))
* **sync:** a ruled issue's task names where its text came from and what let it in, as data (T5012) ([c082a11](https://github.com/teamrig/teamrig/commit/c082a1176ee72e5dba225044d99117131a8910d5))
* **sync:** a tracker's trust rule and its evaluator: never wins, a project's never adds to the site's, an unknown fact is never inside (T5012) ([596cf96](https://github.com/teamrig/teamrig/commit/596cf9690c17df7764d5f7068cf3de6a7b307561))
* **sync:** the preview lists the inside reporters it lets in, marking those no --yes took (T5012) ([a884cb8](https://github.com/teamrig/teamrig/commit/a884cb8a49ad147328cbe6abc1c873dd217b480d))
* **sync:** the preview says why the trust rule let in or kept out each issue, by ref (T5012) ([e3fe165](https://github.com/teamrig/teamrig/commit/e3fe165548f5077252aa1b7448ce366e7ed95a3f))
* **terminals:** a pinned run starts in kit mode on ask, and the kit finds kit requests served outside it (T4981) ([d4dd31b](https://github.com/teamrig/teamrig/commit/d4dd31b48fe20a56af06577832d29357eec820ea))
* **terminals:** the kit reads an outside terminal's world through kit requests on the protocol (T4981) ([425c039](https://github.com/teamrig/teamrig/commit/425c039f732a4de31f765a2906a0f4e4ccb477cd))
* **wake:** teamrig wakes a Codex CLI session through codex queue (T5059) ([d40c2b5](https://github.com/teamrig/teamrig/commit/d40c2b525af06732b38fa20d803e56f1375d6dac))


### Bug Fixes

* **antigravity:** empty prefixAllowRules and record live ~ and trailing-* findings ([175b536](https://github.com/teamrig/teamrig/commit/175b536a57c9d16f3a2080bf268bb67deb6488d2))
* **antigravity:** ship only proven denyLines, bind permissions conformance, and align proof date ([67c5e59](https://github.com/teamrig/teamrig/commit/67c5e59e0c73f2562632f3defde545c962004452))
* **antigravity:** update deny lines, bypass key, routes label, and partial proof ([2e27c31](https://github.com/teamrig/teamrig/commit/2e27c31e9dcf226bf95d1bd8daf6139058e20e51))
* **antigravity:** use docs-relative proofs/ path in parity evidence link ([e152ad5](https://github.com/teamrig/teamrig/commit/e152ad5d91957fa76d723bb130d56a659e97cd91))
* **automode:** the delivery line covers only the caller's own session, read rows for public issues, and names the saved key off merge (T5338) ([7dbe17c](https://github.com/teamrig/teamrig/commit/7dbe17c793c3452388bdd424ec6e9e52ceb9a401))
* **budget:** a transcript's snapshot takes any host's session id (T5050) ([596bc87](https://github.com/teamrig/teamrig/commit/596bc87fe83efd638909bf42a7cc3c431da98d6b))
* **budget:** the report's stopped line says a stop only warns under overAction warn ([ad12610](https://github.com/teamrig/teamrig/commit/ad12610819556f4d1418e08bddcde1c15c782338))
* **budget:** under overAction warn, budget cut says it only warns ([#922](https://github.com/teamrig/teamrig/issues/922)) ([0af0d20](https://github.com/teamrig/teamrig/commit/0af0d20018bfb3be923bdd425a0b30eb59f10ee4))
* **cli:** launch and restore lines name the running host, not Claude Code (T5006) ([8588cfa](https://github.com/teamrig/teamrig/commit/8588cfa385e793be04f973c4541c6454e749878f))
* **conformance:** a host's launch arguments carry the session's settings file (T4980) ([1a35b39](https://github.com/teamrig/teamrig/commit/1a35b3916610b67199e3a4d35f0f0db7484944ed))
* **core:** shared stores take any host's session id, not only Claude Code's UUID (T5050) ([7e9cdcf](https://github.com/teamrig/teamrig/commit/7e9cdcf8335b28155ac90a163bfb934636794993))
* **github:** a gh run that never reached GitHub says the network failed, not the token (T5089) ([2315ca6](https://github.com/teamrig/teamrig/commit/2315ca64bae88034380d7fb70e2796f0993c63dd))
* **github:** send an issue's text to gh on stdin, so a body past 32 KB opens, comments and edits on Windows (T5636) ([561063a](https://github.com/teamrig/teamrig/commit/561063a58a193cb0fc25d7bbbca25260e542f6f3))
* **hooks:** a prompt the AI CLI submitted itself does not move the session the UI follows (T5388) ([29f92f0](https://github.com/teamrig/teamrig/commit/29f92f074c01888e9f61077a7193e7d26f7d6e5c))
* **hooks:** a turn end tells on stderr that its idle pass did not run (T5059) ([c9503aa](https://github.com/teamrig/teamrig/commit/c9503aa878726f6a9bc0f5b47595f8ba0b2cefbc))
* **hooks:** the hand-step lint lets by a quote of what a call returned (T5359) ([365b0b6](https://github.com/teamrig/teamrig/commit/365b0b6f5ad8f4b8179c358223c8401268bf0cf5))
* **hooks:** the hand-step lint takes a quote only from a past-tense lead-in ending on a colon (T5359) ([dd9e0b5](https://github.com/teamrig/teamrig/commit/dd9e0b5f3fa06fbb19057703faebea059e2a4379))
* **hooks:** the restriction read ends quietly on a failed transcript read or reader (T5089) ([619d831](https://github.com/teamrig/teamrig/commit/619d831644720cad52c54f51a8e39d81da9d72c7))
* **install:** a later install run clones afresh beside the old install and swaps, never running git inside it (T5557) ([6e859d2](https://github.com/teamrig/teamrig/commit/6e859d2c3397031ef13a403d1bdd4ecb65548834))
* **install:** install-teamrig starts its programs hidden, and its whole run is testable (T5557) ([8c3c90f](https://github.com/teamrig/teamrig/commit/8c3c90f0c29a498964299420ee960971b2e21400))
* **install:** the install script's preview says it wrote nothing to the kit home either (T5278) ([7c533fc](https://github.com/teamrig/teamrig/commit/7c533fc1db1d4c01662837039c8c641ecc26568e))
* **kit:** a damaged kept version drops its source record so the next session start copies it again (T5522) ([23767f5](https://github.com/teamrig/teamrig/commit/23767f599fb23742afb9b1034061b209e9f39a19))
* **kit:** a kept version from another build moves nothing, and kit use needs its source record (T5387) ([2435eec](https://github.com/teamrig/teamrig/commit/2435eec23337098dfebfd2f27ecdf18f36b3c112))
* **kit:** a session start hashes its kept version's files and copies a damaged one again (T5522) ([5121442](https://github.com/teamrig/teamrig/commit/51214420b28481fd28bb9fae3373d11575d2141b))
* **kit:** a start of an older plugin than current logs it and names kit use &lt;v&gt; in its note (T5278) ([d5520ac](https://github.com/teamrig/teamrig/commit/d5520ac44ba88474ed19a4856f765105db7ff0ef))
* **kit:** an install replaces a kept version by moves, never a half-removed folder (T5278) ([160dedc](https://github.com/teamrig/teamrig/commit/160dedcf81cdf3db0a7c8ab57e7f457f517ab506))
* **kit:** kit use and kit prune write under the install lock, waiting up to 30 s, and refuse past that (T5387) ([b5035ec](https://github.com/teamrig/teamrig/commit/b5035ec61f2d5ae15d1d6f028e98ae41d1445d82))
* **kit:** prune keeps only the newest newer version and removes what stopped installs left (T5278) ([5b839b8](https://github.com/teamrig/teamrig/commit/5b839b8de072c7ce07641ce9a71632ae05ac147f))
* **kit:** records that disagree, or only one of them, move nothing at an install (T5387) ([e4144c1](https://github.com/teamrig/teamrig/commit/e4144c148f1f20c5ee11e481cf64bc4f355c13b3))
* **kit:** the kit tree copies what a root that is itself a link names (T5278) ([dd259c2](https://github.com/teamrig/teamrig/commit/dd259c25f18fe6a4a5f9e066d499504877242f32))
* **kit:** the launcher runs when started through a linked kit home, reading both paths as real ones (T5278) ([13de65c](https://github.com/teamrig/teamrig/commit/13de65c61de71e697174368f7617c029c3513e4d))
* **meeting:** --meets &lt;team&gt;/&lt;id&gt; books only a team below the caller's, with no --tasks ([#834](https://github.com/teamrig/teamrig/issues/834)) ([c2f0dde](https://github.com/teamrig/teamrig/commit/c2f0dde14a1067637ce469c6ceb1282a785ec359))
* **meeting:** --meets takes &lt;team&gt;/&lt;id&gt; for a session of a team in the caller's tree ([#834](https://github.com/teamrig/teamrig/issues/834)) ([9b05e41](https://github.com/teamrig/teamrig/commit/9b05e41e024b3f2a835deeb2271b74f89b7ef20a))
* **open:** keep each first prompt launch passes as teamrig's, so the UI does not follow it (T5388) ([6c3c4c2](https://github.com/teamrig/teamrig/commit/6c3c4c2ef7c657fe42ea25fab1883de92f7cfbcc))
* **path:** a program search skips PATH's relative folders, so it never starts a file the working tree holds (T4979) ([ca4038d](https://github.com/teamrig/teamrig/commit/ca4038d564300881ecd12a1891c434c67352b7c5))
* **permissions:** kit versions stays a prompted read until the security reviewer reads it as a route (T5278) ([9708f5a](https://github.com/teamrig/teamrig/commit/9708f5a53bfc9f8289fad467b27ddf275d8aea3d))
* **push-guard:** a compose, stack or build file on stdin asks when it names a push ([69b8e8b](https://github.com/teamrig/teamrig/commit/69b8e8b7d1622fbe8cf2c246312cdca99a3968a2))
* **push-guard:** a pipe into make, docker or podman asks only where it runs stdin ([64ee6b8](https://github.com/teamrig/teamrig/commit/64ee6b8a64a32317b31e4383bffeb119dac7555a))
* **push-guard:** ask when ssh, tmux, watch, at and the like run a command that names a push ([0beb616](https://github.com/teamrig/teamrig/commit/0beb61649e7ab7a662ff723031d1905bcb1b8cf0))
* **push-guard:** count fish's autoloaded functions and a bare repository's hooks as later code ([6a84099](https://github.com/teamrig/teamrig/commit/6a840994383ae92f9648b2fbd2c37e59f851ff66))
* **push-guard:** one budget of nested reads per line, refused past it ([a401034](https://github.com/teamrig/teamrig/commit/a401034956f0b46c29cbc6dfe16285ef83b62179))
* **push-guard:** only /etc/profile counts as a startup file named profile ([c86ebb8](https://github.com/teamrig/teamrig/commit/c86ebb86ce6b39d0a16dee9df2ebfbd39a56eb3f))
* **push-guard:** read every stdin name and option bundle make takes, and docker stdin unless data ([b932404](https://github.com/teamrig/teamrig/commit/b9324047300c0c4f8a909289a34f6e6afcfb2362))
* **push-guard:** read ssh config commands, crontab entries and expect scripts as the runner does ([630ae59](https://github.com/teamrig/teamrig/commit/630ae59714ded2f3881fd9d36efb2ac0fd30b30c))
* **push-guard:** read the command a runner is handed as the shell there reads it ([7fdbc30](https://github.com/teamrig/teamrig/commit/7fdbc30693357b3f6f9454b4413f0ccecd8d41b7))
* **queue:** judge the commit charge against the limit the page files can grow to (T5622) ([eb52139](https://github.com/teamrig/teamrig/commit/eb52139b52386f457ae02c86948d6f37eb20e13c))
* **register:** a snapshot task line writes a blocker as p0 with its mark, so it reads back (T5541) ([1e99e87](https://github.com/teamrig/teamrig/commit/1e99e87e2ca64f06ec2b7ab68728c8aea9f19703))
* **register:** the register route's posting-flag guard and the guide's host words count --issue-later (T5457) ([64d6499](https://github.com/teamrig/teamrig/commit/64d6499bf3faeb59a11030e0feb91e0b44e9b498))
* **secret-guard:** a word naming .credentials.json outright counts as listed in any folder (T4870) ([0054634](https://github.com/teamrig/teamrig/commit/0054634810a31cdd6075221f51fe63a38cf97d91))
* **ship:** a run read as completed settles only its own attempt's jobs ([#1341](https://github.com/teamrig/teamrig/issues/1341)) ([d2ef292](https://github.com/teamrig/teamrig/commit/d2ef29241ac7e83f95ca3f95caa8b8ecf251e8c6))
* **ship:** a run stopped before its plan is committed again leaves the branch on its start head ([#1240](https://github.com/teamrig/teamrig/issues/1240)) ([3b83cd4](https://github.com/teamrig/teamrig/commit/3b83cd46f4bc5b759bc826a7bae6c9750f9f2e0b))
* **ship:** a spec that a job listed running after its run completed ends the wait at once ([#1341](https://github.com/teamrig/teamrig/issues/1341)) ([22867ff](https://github.com/teamrig/teamrig/commit/22867fff25e4e46c0911d488ee0fb3c4b457cb01))
* **ship:** each awaited check gets a time limit, so a stuck check frees the ship slot ([#1341](https://github.com/teamrig/teamrig/issues/1341)) ([09a0237](https://github.com/teamrig/teamrig/commit/09a0237371aed327a7ca5041edf668a5709cdc73))
* **ship:** the held plan's stash commit is logged when the run holds it, so a failed restore step still leaves its sha ([#1240](https://github.com/teamrig/teamrig/issues/1240)) ([6d1d0d5](https://github.com/teamrig/teamrig/commit/6d1d0d567b0e50a30125e39971b82c1a594ce414))
* **ship:** the restore cleans each stray as a literal path, so a glob-like name leaves the untracked plan files ([#1240](https://github.com/teamrig/teamrig/issues/1240)) ([bd37092](https://github.com/teamrig/teamrig/commit/bd3709286ae8a9328095de1e696d437a51b3c624))
* **ship:** the restore marks each stray :(literal), which a pathspec environment setting cannot refuse ([#1240](https://github.com/teamrig/teamrig/issues/1240)) ([85219cd](https://github.com/teamrig/teamrig/commit/85219cdd254a6c5a4471f9634c73d79b4a467031))
* **sync:** a project's trust import key is refused as not read yet, never parsed and ignored (T5012) ([fb6ef5c](https://github.com/teamrig/teamrig/commit/fb6ef5c4d559036dec15aa95c3f28a8692ea5f6c))
* **wake:** keep a wake's prompt with the turn log off too, so the UI does not follow a woken tab (T5388) ([f8cb9b6](https://github.com/teamrig/teamrig/commit/f8cb9b607c0ebface15e06bf7607e29a75e4bfd3))
* **wake:** under budget.overAction warn a session past its daily budget is not held ([#922](https://github.com/teamrig/teamrig/issues/922)) ([3596430](https://github.com/teamrig/teamrig/commit/3596430b4b9b02f7d1737c1d30be703c349d03f0))
* **worktree:** --delete-branch takes a rebase-landed branch, saved to a bundle first (T5506) ([20c0d34](https://github.com/teamrig/teamrig/commit/20c0d3423235859d923fbe610965047b36262a52))


### Performance Improvements

* **kit:** a session start that changes nothing settles without the install lock or a re-hash (T5278) ([64fcf4e](https://github.com/teamrig/teamrig/commit/64fcf4e565265f64b7acafacf74a6e18285a52cc))

## [0.509.0](https://github.com/teamrig/teamrig/compare/teamrig-v0.508.0...teamrig-v0.509.0) (2026-11-24)


### Features

* **hooks:** a shell word as the path the shell hands on, with what only the running shell knows marked (T5278) ([75d97a2](https://github.com/teamrig/teamrig/commit/75d97a2c71f115a24d224f7cdc02e3e132b52f82))
* **hooks:** an install guard refuses a session's write of teamrig's install and a host's hook files (T5278) ([0b98c74](https://github.com/teamrig/teamrig/commit/0b98c74092ca436d328ccbba648fb719db96dd3f))
* **hooks:** every host runs the install guard on each write and shell call, from teamrig hook install-guard (T5278) ([304cbd4](https://github.com/teamrig/teamrig/commit/304cbd44332a950683e20620660a61c1a6080163))


### Bug Fixes

* **hooks:** the install guard follows more of the variables a bash line binds (T5378) ([7283c2b](https://github.com/teamrig/teamrig/commit/7283c2bafff3c2329ae324e4105726e4b49352db))
* **hooks:** the install guard reads a bash variable bound to a pattern as that pattern (T5369) ([cb03fc8](https://github.com/teamrig/teamrig/commit/cb03fc82fab635e1ee1245f97bcaed7834dc2189))
* **hooks:** the install guard reads a bash variable the line binds before it reads it (T5278) ([0c5a20b](https://github.com/teamrig/teamrig/commit/0c5a20bc77f64d397eb8ae369bfb775464a2a42b))
* **hooks:** the install guard reads a WSL /mnt drive path as the Windows drive (T5278) ([4a5b284](https://github.com/teamrig/teamrig/commit/4a5b28422e9b010e93207f09977bd8dbb3098904))
* **hooks:** the install guard reads the line a nested shell runs with the same word pass (T5278) ([2fd299f](https://github.com/teamrig/teamrig/commit/2fd299ffcf44f642647f1f065e9062c85fa1b7b7))
* **hooks:** the install guard reads the static text a line pipes or substitutes into a shell (T5278) ([39d93b1](https://github.com/teamrig/teamrig/commit/39d93b114f2601c438982ba93c340a9b014d2a89))
* **hooks:** the install guard refuses a line that nests shells past what it reads (T5278) ([d75220b](https://github.com/teamrig/teamrig/commit/d75220bf62de8922e2b9383537cc7d8001ccf5bf))
* **hooks:** the install guard refuses the guarded folder itself, and a glob that can match its name (T5278) ([9ee1a31](https://github.com/teamrig/teamrig/commit/9ee1a3135065cffaa7d7c25f4120c4bc3ffe7b66))
* **hooks:** the install guard resolves each shell word as a file tool's path, and a glob or substitution that can complete to a guarded entry (T5278) ([4b721bb](https://github.com/teamrig/teamrig/commit/4b721bba31950c8ed597840861083a8f9ec7c6d7))
* **hooks:** the install guard resolves the words after a cd in the line against that folder (T5278) ([d603f73](https://github.com/teamrig/teamrig/commit/d603f73ea2fa30fffd3da5e67f86ddcb644a6385))
* **push-guard:** a cmd line joined from words quotes only a word with a blank, as its caller does (T5278) ([d65bc86](https://github.com/teamrig/teamrig/commit/d65bc86d13705075c0ea08899aa59f9f50ad5d96))
* **update:** read a plugin whose entry names another repository from that repository (T5374) ([6b8743e](https://github.com/teamrig/teamrig/commit/6b8743eebf1b6cdfad847103d654e4098b49e6bf))

## [0.508.0](https://github.com/teamrig/teamrig/compare/teamrig-v0.507.0...teamrig-v0.508.0) (2026-11-24)


### Features

* **register:** a task counts the time it spent in progress over its stretches (T5043) ([5aaca47](https://github.com/teamrig/teamrig/commit/5aaca477e069554f21c86de50e13a94be6b705c9))


### Bug Fixes

* **check:** STALE counts time in progress only, never time waiting (T5043) ([41319ac](https://github.com/teamrig/teamrig/commit/41319ac6d1d58f7cccc5ee501c40928bb7f0b379))
* **codex:** setup hooks keeps interactive shells off in each profile that sets them (T5296) ([5fbf5c3](https://github.com/teamrig/teamrig/commit/5fbf5c371c13a6324ad73df5e560d1063f0c3d0f))
* **exec:** refuse a node with a compile cache, as a foreign NODE_OPTIONS is refused ([4a1b9fa](https://github.com/teamrig/teamrig/commit/4a1b9fa732c9d4cba0d9a41c258024f5f72fbca9))
* **issues:** the field push writes an issue from the one task speaking for it (T5289) ([39c59cc](https://github.com/teamrig/teamrig/commit/39c59cc457ad5494ad51c83bf75e956db67e2d50))
* **push-guard:** read a teamrig runner as opaque when a word before its -- is only known at run time (T5346) ([ba07591](https://github.com/teamrig/teamrig/commit/ba0759128f1a97af2c3ec08aefc0fb5046ab02cf))
* **ui:** teamrig ui takes the --home its own window or split hands on (T5353) ([b77e39e](https://github.com/teamrig/teamrig/commit/b77e39e68069d7b58469be1449e530d01cc3583b))

## [0.507.0](https://github.com/teamrig/teamrig/compare/teamrig-v0.506.0...teamrig-v0.507.0) (2026-11-24)


### Features

* **adapters:** the GitHub, Claude Code and Jira declarations name their product's own words (T4860) ([a43c923](https://github.com/teamrig/teamrig/commit/a43c9230b06a22f15ceff8b7bca068fe97cc163c))
* **ci:** the count checks hold each count to the base commit's baseline too, with --base (T5014) ([17dddfd](https://github.com/teamrig/teamrig/commit/17dddfda6083c875848bff26ed25c3b3edf74e41)), closes [#2236](https://github.com/teamrig/teamrig/issues/2236)
* **cli:** doctor prints the shared install steps after its findings, each probed live with its fix (T5075) ([c005f29](https://github.com/teamrig/teamrig/commit/c005f29627cc9be29bf09001b61ce9db88ba362b))
* **cli:** hook hand-trace logs a mod hand's trace in state/hand-trace.jsonl ([#920](https://github.com/teamrig/teamrig/issues/920)) ([efe58ab](https://github.com/teamrig/teamrig/commit/efe58ab94ff885a6f9bd30f7d9a204d779fe0145))
* **cli:** teamrig skills step prints a step's text from the team's host and connectors (T4860) ([903531c](https://github.com/teamrig/teamrig/commit/903531cac8e47fb44a6804bf2ba8d161e12499cf))
* **codex:** a line editor sets one boolean key in Codex's config.toml, keeping every other line (T5270 C2) ([0d19b98](https://github.com/teamrig/teamrig/commit/0d19b98882a99d713ae71adea91c6f33d059edb2))
* **codex:** setup hooks turns interactive shells off in the person's config.toml (T5270 C2) ([67fa3bb](https://github.com/teamrig/teamrig/commit/67fa3bbde318990108fe3d7aacea0e34908d4a91))
* **core:** a wait on an unref'd timer, as a runtime port, for a limit that must not hold the CLI open (T5075) ([c7c32b0](https://github.com/teamrig/teamrig/commit/c7c32b0ed6ab10cdde70a1d14be08b695e2f6405))
* **core:** a writer for the stored host session field under a store's old name (T4762) ([c473082](https://github.com/teamrig/teamrig/commit/c4730824cd4868f14592135a67a46364d6612e29))
* **core:** findProgram can look for the extensions a shell runs on Windows, a .cmd shim among them (T5075) ([8866ac2](https://github.com/teamrig/teamrig/commit/8866ac264c2632a3522a445c8012dd0878c43249))
* **github:** a conflict's news line says the way out (T2693) ([620b57a](https://github.com/teamrig/teamrig/commit/620b57acecf74b29a76f511b7a313abb0bcbf7aa))
* **github:** a new outside pull request gets a task for the watcher, due by its answer target ([#1350](https://github.com/teamrig/teamrig/issues/1350)) ([391d4aa](https://github.com/teamrig/teamrig/commit/391d4aa14e43b54e75d385ac5651272e99968056))
* **install:** an ordered install check, each step a live probe with its fix, and the steps every host shares (T5075) ([667a486](https://github.com/teamrig/teamrig/commit/667a486fb4097629a12eb86abd75d0a91a6f8825))
* **install:** each install step names the release that first needed it, so an update can name the steps new to it (T5075) ([d2b49dc](https://github.com/teamrig/teamrig/commit/d2b49dc01760f0b8ba5c8521b7f5483de3cb7fc5))
* **mod:** a watch that traces a hand's tick that throws or stays unsettled ([#920](https://github.com/teamrig/teamrig/issues/920)) ([6659355](https://github.com/teamrig/teamrig/commit/6659355aa51e8bd16678d225aad5a10cd259d6e4))
* **plugin-api:** a closed registry of the steps an adapter may serve as text, each with a neutral fallback (T4860) ([0320628](https://github.com/teamrig/teamrig/commit/03206285993b00e91ca3ed92c2f6d51ce6387b02))
* **plugin-api:** a declaration may list the registry steps it serves and its product's own words (T4860) ([1372e26](https://github.com/teamrig/teamrig/commit/1372e2642dfe0e2782aa8ed0ffbf337813d06e7e))
* **plugin-api:** hosts and connectors ship their own step texts, read by the loader (T4860) ([22d947f](https://github.com/teamrig/teamrig/commit/22d947fbef3d89553db1df2be5298414810e25dc))
* **plugin-api:** plugin API 0.2.0 brings a declaration's optional steps and terms (T4860) ([0ee86e9](https://github.com/teamrig/teamrig/commit/0ee86e9b42cdfdbf36014d4f525222d1ea2ae1e2))
* **ui:** teamrig ui runs teamrig-pane 0.83.1's released UI, pinned by its sha256 (T5279) ([b3e6dbf](https://github.com/teamrig/teamrig/commit/b3e6dbf417e8d0030dcef2723093ba709d1951f6))
* **worktree:** refuse a new branch off the team's branch pattern, delivery.branches.enforce turns it off ([#1433](https://github.com/teamrig/teamrig/issues/1433)) ([dad5fe1](https://github.com/teamrig/teamrig/commit/dad5fe18201f70863629ce345fad870957a13493))


### Bug Fixes

* **ci:** a change to tools/lib, tools/scrub, tools/dco or tools/build runs every check ([#1822](https://github.com/teamrig/teamrig/issues/1822)) ([ea4f6ad](https://github.com/teamrig/teamrig/commit/ea4f6ad9f7acf699a5716a3afd54801e7c9e194d))
* **codex:** a SessionEnd hook asks for no more than the 3 seconds Codex gives it (T5263) ([07246f2](https://github.com/teamrig/teamrig/commit/07246f2d3e975f40005aacf6113eb6f73e10f53a))
* **codex:** Codex hook lines name the Codex host, never the Claude Code one (T5058) ([f5a6974](https://github.com/teamrig/teamrig/commit/f5a6974e779f989213927abd4494cd7cdc7ea091))
* **codex:** every Codex session teamrig starts runs with interactive shells off (T5270 C2) ([a30fe2f](https://github.com/teamrig/teamrig/commit/a30fe2f857e46465a92f9d7dca43df5adf72f20b))
* **config:** a service role command only a newer teamrig knows is a warning, not a lock-out ([#1478](https://github.com/teamrig/teamrig/issues/1478)) ([07ee240](https://github.com/teamrig/teamrig/commit/07ee2409641f3a344eee87ae373bac4af718ac5d))
* **config:** main's newer tests take the load's warnings and a command the role table still has ([#1478](https://github.com/teamrig/teamrig/issues/1478)) ([3941780](https://github.com/teamrig/teamrig/commit/3941780fa547248786e1ce8b16a97758a547d11b))
* **config:** the unknown command warning names a typo too ([#1478](https://github.com/teamrig/teamrig/issues/1478)) ([48a868e](https://github.com/teamrig/teamrig/commit/48a868e2a1e0e42bd23fa883f1514906311121c5))
* **git:** a failed git names the last lines it printed on stdout (T4130) ([438fd6a](https://github.com/teamrig/teamrig/commit/438fd6a23f5d79cf3267244bc08cf3f65a4dc0a4)), closes [#1563](https://github.com/teamrig/teamrig/issues/1563)
* **hooks:** the clear hooks' lock waits end before the clear hand's 30 s limit ([#920](https://github.com/teamrig/teamrig/issues/920)) ([5ed14f2](https://github.com/teamrig/teamrig/commit/5ed14f2afeababdc0e9b338e3a23450091d67b76))
* **hooks:** the exec guard and the effects table know hook hand-trace ([#920](https://github.com/teamrig/teamrig/issues/920)) ([80a53b0](https://github.com/teamrig/teamrig/commit/80a53b067dd308585a21bb34e474495dc883e737))
* **install:** doctor's cli step reads the kit launcher as this install and fixes with a new session (T5075) ([59b2743](https://github.com/teamrig/teamrig/commit/59b274396cb8771fabef2259fe5b4d949d9d2ab0))
* **install:** the cli step reads the launcher folder from cliLauncherFolder and names doctor's cli-path finding when cliOnPath is off (T5075) ([2e02a07](https://github.com/teamrig/teamrig/commit/2e02a0776de7aab7efba981fc15806c655f97030))
* **mod:** every hand's tick runs through the watch; a failed band clear no longer stops the hands ([#920](https://github.com/teamrig/teamrig/issues/920)) ([ac35e4d](https://github.com/teamrig/teamrig/commit/ac35e4d93f70bfb666e550bff68f8851af2cd437))
* **permissions:** skills step stays off the read route until the security reviewer reads it (T4860) ([60780c8](https://github.com/teamrig/teamrig/commit/60780c813e070ce12c932c0d28cfd0bb28c0d1e3))
* **plugin-api:** adapters read the step-text types through the plugin API's one file (T4860) ([fe93c08](https://github.com/teamrig/teamrig/commit/fe93c08a92c923b5f175d1090e7fe4514dbc2c79))
* **refresh:** a scheduled job's prompt does not cancel a pending restart ([4b876d9](https://github.com/teamrig/teamrig/commit/4b876d9f22471eff77ca87797bf122db5fdd49df))
* **refresh:** a scheduled prompt is a live job's prompt, not any prompt after a fire ([14dec6c](https://github.com/teamrig/teamrig/commit/14dec6c17e9bf5a6f2450f2060b112b9255d1f6b))
* **refresh:** arm the restart of a session that is woken anyway instead of parking it ([e9336ed](https://github.com/teamrig/teamrig/commit/e9336edd172f25d6e282a5e96c266af2a4712bf5))
* **refresh:** the carry note after a /clear lists the old jobs to check with CronList ([#2198](https://github.com/teamrig/teamrig/issues/2198)) ([895ac5a](https://github.com/teamrig/teamrig/commit/895ac5a23d7bf9b439424c8e1a24ecd7f7ee654e))
* **release:** a release commit's catalog installs from the marketplace's own checkout, naming no branch (T5224) ([4fe9545](https://github.com/teamrig/teamrig/commit/4fe9545eff7bdcea8327cbab92acf985569727d7)), closes [#2378](https://github.com/teamrig/teamrig/issues/2378)
* **release:** hold v0.506.0 from the stable promote, as its catalog installs from preview (T5224) ([43eaf42](https://github.com/teamrig/teamrig/commit/43eaf42d65c2ed14db456480937f392f2b2897f2)), closes [#2378](https://github.com/teamrig/teamrig/issues/2378)
* **roles:** refuse a grant or revoke while the config has a warning ([#1478](https://github.com/teamrig/teamrig/issues/1478)) ([9f7e773](https://github.com/teamrig/teamrig/commit/9f7e7736d3ef03bd9f5288c50f628f6b1245c2f2))
* **ship:** teamrig-pane's merge takes its Node 22 or Node 24 test jobs, conditional on the summary (T5286) ([6aeb1c6](https://github.com/teamrig/teamrig/commit/6aeb1c66e2ee783a15f3a944b685ce85794ef8e0))
* **ui:** teamrig ui prints OPENED only once the UI in its window or split starts (T5261) ([8dd9ba0](https://github.com/teamrig/teamrig/commit/8dd9ba05242b25b7c616ac3dee9fcdc89287588a))
* **worktree:** a new branch name is at most 255 characters, the most its worktree folder name holds ([#1433](https://github.com/teamrig/teamrig/issues/1433)) ([08314a7](https://github.com/teamrig/teamrig/commit/08314a7e943e8b4bb35f21935587ead5c43429b5))
* **worktree:** the branch pattern check reads each pattern part in one pass over the name ([#1433](https://github.com/teamrig/teamrig/issues/1433)) ([0fe2c41](https://github.com/teamrig/teamrig/commit/0fe2c41e9451e848d15cf5e50755e7383bb386e1))
* **worktree:** the branch pattern check splits neighbouring placeholders in linear passes, not by regex backtracking ([#1433](https://github.com/teamrig/teamrig/issues/1433)) ([a101a2a](https://github.com/teamrig/teamrig/commit/a101a2a021c800f9304a09b06e40af39a4ce117b))


### Performance Improvements

* **cli:** a prompt reads the transcript for a scheduled fire only while a restart waits ([502af90](https://github.com/teamrig/teamrig/commit/502af909c5eb61aef287c02937f3b87006a98b84))

## [0.506.0](https://github.com/teamrig/teamrig/compare/teamrig-v0.505.0...teamrig-v0.506.0) (2026-11-23)


### Features

* **antigravity:** adapt to new HostPorts members and EditCall.files ([5028cee](https://github.com/teamrig/teamrig/commit/5028ceeedb164d24b2e483fea8e475fbc092ae66))
* **antigravity:** agy's status line puts teamrig's launcher beside its own line (T4752) ([647354e](https://github.com/teamrig/teamrig/commit/647354e3005e364f78e282e99dd95c14de364a88))
* **antigravity:** check an Antigravity hook input against its event's shape (T4752) ([ff41648](https://github.com/teamrig/teamrig/commit/ff41648b78deaba43e2ec377cb1d2a0f0c345162))
* **antigravity:** rewrite teamrig's hooks file as one Antigravity loads (T4752) ([e00f26f](https://github.com/teamrig/teamrig/commit/e00f26fed9d3cac3aae89d85c57413030dedf921))
* **antigravity:** the adapter serves agy's status-line port (T4752) ([148b02a](https://github.com/teamrig/teamrig/commit/148b02ac9f9895d25577652f307da6c2df3b69d0))
* **antigravity:** the hook bridge takes the event its command line names and checks the input against it (T4752) ([6148566](https://github.com/teamrig/teamrig/commit/6148566a3b03ab56ec2f4a5ed1567cb6453859de))
* **cli:** a run works in the host its command line names, the team's first host else (T4752) ([1419535](https://github.com/teamrig/teamrig/commit/14195350c1184b46d7b8fbaa8c78ae5c9b09ad2a))
* **cli:** a runtime port for the person's terminal and the store's writes, for teamrig key (T4897) ([91dfb34](https://github.com/teamrig/teamrig/commit/91dfb34930a8c97d85179acc638888286a13596a))
* **cli:** teamrig key check asks GitHub whose a saved key is, its kind, rights and expiry, and key add checks the key it saved (T4897) ([6420717](https://github.com/teamrig/teamrig/commit/6420717fd976fcaefe882e3737bcb72542cf4a20))
* **cli:** teamrig key list, add and remove for GitHub keys (T4897) ([1f79f44](https://github.com/teamrig/teamrig/commit/1f79f4494a34d96b5849ac8c294857fdd6584c0a))
* **cli:** the runtime tells whether the run has a terminal a person types in (T5105) ([219e10b](https://github.com/teamrig/teamrig/commit/219e10b10e82794b8c29eb0b430af2de19fe986d))
* **config:** a team names the hosts its sessions run on (T4752) ([cc5d77e](https://github.com/teamrig/teamrig/commit/cc5d77ef9c1d09ad0ce8d74210df2fdd7d28c13f))
* **config:** the hosts key takes antigravity-cli, the adapter teamrig now ships (T4752) ([6acd188](https://github.com/teamrig/teamrig/commit/6acd18843247d2ae176d3865334e2151d607458b))
* **credentials:** the store's save and remove commands on each OS, for teamrig key (T4897) ([9bd3da6](https://github.com/teamrig/teamrig/commit/9bd3da6ca4b66166a58d6c9fc699ec79b9bc1e5f))
* **hooks:** a hook takes the event its host named with --host-event (T4752) ([ee0e889](https://github.com/teamrig/teamrig/commit/ee0e88912a53f06d43f52230dd3db3b6263ad67b))
* **hooks:** each hook line names its host, agy's lines name antigravity-cli (T4752) ([afad5f9](https://github.com/teamrig/teamrig/commit/afad5f9b93637611adf2d2154cf4f23ba9ff79d8))
* **hosts:** add Antigravity hook bridge ([607c463](https://github.com/teamrig/teamrig/commit/607c4638a375633a11752001d8611762e55c2cc0))
* **hosts:** add Antigravity paths and specs ([babc4b4](https://github.com/teamrig/teamrig/commit/babc4b41d7fa870d7b54147c0b90953471d885c3))
* **hosts:** add Antigravity tool call normalizer ([7733926](https://github.com/teamrig/teamrig/commit/773392636f312c9ed90cdf76b5c4fdc9738b2ef6))
* **hosts:** add unsupported launcher port to Antigravity adapter ([b3f883c](https://github.com/teamrig/teamrig/commit/b3f883c84ddce94a1a1e231ae649a52d4a97c665))
* **hosts:** register Antigravity host adapter and declaration ([1115275](https://github.com/teamrig/teamrig/commit/1115275eb59052760b727867ea6367a71f2de0f6))
* **open:** a split of the run's own tmux or Windows Terminal window (T5105) ([86b5202](https://github.com/teamrig/teamrig/commit/86b52023328a1e87181fc7a6e0f11c06af5bdc64))
* **ui:** teamrig ui with no terminal of its own shows the UI in a split beside the session (T5105) ([cea4b86](https://github.com/teamrig/teamrig/commit/cea4b8618dd4858cfc7f10f0efe0db7620b8720f))


### Bug Fixes

* **antigravity:** align schema hosts, codex hooks spec, and adapter coverage ([732de45](https://github.com/teamrig/teamrig/commit/732de459ad3114bf5dce89c542f0418241c72f41))
* **antigravity:** hook matchers name agy's tools, so PreToolUse fires on run_command (T5033) ([cffbf41](https://github.com/teamrig/teamrig/commit/cffbf412e07196c2827e88a47ab962633e87e847)), closes [#2244](https://github.com/teamrig/teamrig/issues/2244)
* **antigravity:** set session mark to ANTIGRAVITY_CONVERSATION_ID with agy 1.5.8 fixture ([ca6b9a2](https://github.com/teamrig/teamrig/commit/ca6b9a2b05a95e0cf1b0f414e87758ac26440816))
* **antigravity:** the status line reads agy's model object, not a text (T5033) ([29bc79f](https://github.com/teamrig/teamrig/commit/29bc79f5f32959cca1afcd5bc72f4a4eaa96ccd9)), closes [#2244](https://github.com/teamrig/teamrig/issues/2244)
* **ci:** the dist smoke finds a hook's sample by its name, past the --host flags its line carries (T4752) ([ee159e4](https://github.com/teamrig/teamrig/commit/ee159e4c4e0df919d917469241193815995e6fbe))
* **cli:** teamrig key add and remove are internal: /teamrig has no terminal to run them in (T4897) ([dd4f173](https://github.com/teamrig/teamrig/commit/dd4f173eb93b9a8d3e00cc065878ff9630330c89))
* **cli:** the key terminal's program is marked shown on purpose: the store's prompt must reach the person (T4897) ([d354160](https://github.com/teamrig/teamrig/commit/d354160ab55d968358e6683a6ee2b5d003b783fc))
* **config:** config get reads a key under a map entry the file holds ([#1467](https://github.com/teamrig/teamrig/issues/1467)) ([dc456e7](https://github.com/teamrig/teamrig/commit/dc456e758393eab8dd14a98d5acae6b21a99b593))
* **guards:** the guard entry takes the --host its hook line names, beside --host-event, each once with a checked value (T4752) ([20d8cf8](https://github.com/teamrig/teamrig/commit/20d8cf88c16c255f20b86bf7cdd018f92be842e6))
* **key:** key add and key remove start the store's tool from its absolute path, never a bare name (T4897) ([6c827aa](https://github.com/teamrig/teamrig/commit/6c827aa84de1468151ee1ad8b91ba2e2e20b6349)), closes [#2178](https://github.com/teamrig/teamrig/issues/2178)
* **permissions:** key list and key check stay off the read route: they read the credential store (T4897) ([b20c679](https://github.com/teamrig/teamrig/commit/b20c67956356be3da36cc3ee1b6cbba563636846))
* **register:** a goal added after a torn last line of the goals file starts its own line (T5142) ([3b3475c](https://github.com/teamrig/teamrig/commit/3b3475c5762584930a5a68d2e0f6ee68efd3d73d))
* **register:** an append after a torn last line starts its own line, so no task is lost and no id reused (T5142) ([0fb11a1](https://github.com/teamrig/teamrig/commit/0fb11a1470af886910dc9c44bb2b318342fe3bed)), closes [#2290](https://github.com/teamrig/teamrig/issues/2290)
* **release:** a published build's marketplace catalog installs from the branch it is on (T5224) ([77b5af0](https://github.com/teamrig/teamrig/commit/77b5af09c199515ff871dd08e6e71c1441c59864)), closes [#2378](https://github.com/teamrig/teamrig/issues/2378)
* **ship:** ship.ts merge goes on catching up a head main keeps moving past, bounded by time, not a count (T5134) ([6fe05d1](https://github.com/teamrig/teamrig/commit/6fe05d1bbea2cfe7cb79644986b29fc47cfe7184))

## [0.505.0](https://github.com/teamrig/teamrig/compare/teamrig-v0.504.0...teamrig-v0.505.0) (2026-11-23)


### Features

* **budget:** the GitHub answerer and the security reviewer are never budget-held (T4388) ([08e861d](https://github.com/teamrig/teamrig/commit/08e861d78f939d9e79f338db1d8ae85e9e148003))
* **check:** STAMP-HOOK names a repository whose commit-msg hook skips teamrig stamp commit, and teamrig's own hook runs it (T4869) ([b7b30dd](https://github.com/teamrig/teamrig/commit/b7b30ddc2075badf2527ab564e375d5e7106b347)), closes [#2110](https://github.com/teamrig/teamrig/issues/2110)
* **cli:** ci rerun starts every job of one CI run again with the saved key (T5063) ([a27a424](https://github.com/teamrig/teamrig/commit/a27a42467df7bb0bfef7d28b15cfbc42171e4d68))
* **cli:** setup hooks --host codex puts teamrig's hooks into the person's Codex hooks file (T4753) ([d7309db](https://github.com/teamrig/teamrig/commit/d7309db8c43f18b180162205011d4269325d898f))
* **cli:** teamrig git-credential answers git's credential helper requests with the saved key (T4897) ([62eb004](https://github.com/teamrig/teamrig/commit/62eb004e17f6ade41c8a83210bcb683cc8d7eb55))
* **cli:** teamrig steps lists the steps teamrig needs its person to take, and steps run takes one after a backup (T5004) ([5c11baa](https://github.com/teamrig/teamrig/commit/5c11baac45ab611a77c8dd9d235281e303f04bb5))
* **codex:** check a Codex hook input against its event's shape (T4753) ([89b26d8](https://github.com/teamrig/teamrig/commit/89b26d83e9bda72a5f0e7f6fb81b7c648e55c9f4))
* **codex:** Codex CLI's hook bridge names no tab title switch (T4753) ([3d4ee9a](https://github.com/teamrig/teamrig/commit/3d4ee9aa4c53e0832eebc0b72222630f316c9b24))
* **codex:** load the Codex CLI adapter, naming its secret files and its agent mark (T4753) ([82cbee4](https://github.com/teamrig/teamrig/commit/82cbee4e9ed70d43be92cc556a304309e3bb96a7))
* **codex:** merge teamrig's hooks into the person's Codex hooks file (T4753) ([9c6b290](https://github.com/teamrig/teamrig/commit/9c6b290e80d0e772d92d1a02199e095f93375fdd))
* **codex:** name Codex CLI's login, prompt history and secret store as secret files (T4753) ([5005f47](https://github.com/teamrig/teamrig/commit/5005f471ef74a34ba2bdae1f4def2eab787fec58))
* **codex:** read an apply_patch text into its file operations (T4753) ([d0679ab](https://github.com/teamrig/teamrig/commit/d0679ab5a8925c5b1d4b1c721cf01523d18e7751))
* **codex:** read Codex CLI's Bash and apply_patch calls as the core's kinds (T4753) ([88f5f9c](https://github.com/teamrig/teamrig/commit/88f5f9c6b0b8681deb20bc5ea815e4e3d8ff483e))
* **codex:** read Codex CLI's hook input and write the reply it reads (T4753) ([4ab05fd](https://github.com/teamrig/teamrig/commit/4ab05fd50155f82935b18152bb9c88bb528ac9c9))
* **codex:** rewrite a teamrig hook's reply as one Codex reads (T4753) ([7d9f302](https://github.com/teamrig/teamrig/commit/7d9f302a11cbab802639de19f9b8ef0aa4126dde))
* **codex:** rewrite teamrig's hooks file as one Codex loads (T4753) ([41699a8](https://github.com/teamrig/teamrig/commit/41699a81ad71e95a1f2738ab67ed3bfb038d4018))
* **codex:** start, resume and fork readers for Codex CLI's session launcher (T4753) ([708ed2f](https://github.com/teamrig/teamrig/commit/708ed2fed1371b67596eae72bbe6bc8658d1ad1d))
* **codex:** tell Codex CLI's session process by its own program exactly (T4753) ([e070ee8](https://github.com/teamrig/teamrig/commit/e070ee8b544ac2490195c63588c1956d82b5d231))
* **codex:** wire Codex CLI's hook bridge and tool calls into its adapter (T4753) ([41bf3e4](https://github.com/teamrig/teamrig/commit/41bf3e4ef178510251712d5de08c661bd0f6ccdc))
* **codex:** wire Codex CLI's session launcher: its id, what a child inherits and its process (T4753) ([16ebfc0](https://github.com/teamrig/teamrig/commit/16ebfc0de88370fa5db3b71371b0ce18b217d94c))
* **config:** a sync block holds the import scope and its caps, with defaults (T5013) ([3838f07](https://github.com/teamrig/teamrig/commit/3838f07ec3329943de623c23cfafb0b4219b3073))
* **config:** cliOnPath.enabled turns off putting teamrig on the user's PATH, read before any launcher step is planned (T5095) ([a735b2a](https://github.com/teamrig/teamrig/commit/a735b2ac1a60141363d4bee44c80fe811845e1ca))
* **config:** commits.stamp turns the Made-by commit trailer off, on by default (T4869) ([534af36](https://github.com/teamrig/teamrig/commit/534af36ca0c78deb89d6230cd69001bd27883906)), closes [#2110](https://github.com/teamrig/teamrig/issues/2110)
* **config:** config set's refusal of an older config says it in plain words and names the step to type (T5004) ([743468e](https://github.com/teamrig/teamrig/commit/743468e2fef9223f53cbaa53df0d0d46cf9f941d))
* **config:** ui.mode picks where teamrig ui shows the UI: terminal, window or both (T5105) ([1ae0fe1](https://github.com/teamrig/teamrig/commit/1ae0fe12376cf84bc8e1580d3c20b12882270094))
* **core:** Files tells a path's real place and whether a plain file is there, not following a link (T5004) ([6b70651](https://github.com/teamrig/teamrig/commit/6b7065124cfb7daddc3b3e9e1f73ad153b6b588f))
* **core:** read and answer git's credential helper protocol (T4897) ([87bf494](https://github.com/teamrig/teamrig/commit/87bf494cfbbd344e7d7221a00f4171dfb78c58a9))
* **delivery:** a line shell keeps one shell open across scripts, each read up to its own marker (T5031) ([85d8d00](https://github.com/teamrig/teamrig/commit/85d8d007777e4d776065a45bc34d40685c1cd201))
* **docs:** the docs check flags a table row whose cell count differs from its header's ([#1828](https://github.com/teamrig/teamrig/issues/1828)) ([1419830](https://github.com/teamrig/teamrig/commit/1419830cfe459d9e0dddd69ee1b08f92fcb2994d))
* **doctor:** doctor names the teamrig bin folder when it is missing from the user's PATH (T5095) ([2ba35e1](https://github.com/teamrig/teamrig/commit/2ba35e1f7061c848c2e1d854a01aa374858a0bfb))
* **github:** answer git's credential request with the repository owner's saved key (T4897) ([17bcd83](https://github.com/teamrig/teamrig/commit/17bcd83df16386096562d5b3dedd5fd323034c77))
* **github:** the code host reads the commits a pull request head carries, each with its patches (T5117) ([b4203ff](https://github.com/teamrig/teamrig/commit/b4203ffb7b9577582cdcb9e7d6b43b2bd45fe899))
* **github:** the host re-runs every job of one CI run with the saved key (T5063) ([83a175c](https://github.com/teamrig/teamrig/commit/83a175cba7d1631a41241b89ac50e2a65c1ba290))
* **hooks:** a prompt the person types marks its session the one they last typed in, a wake never does (T5101) ([d453413](https://github.com/teamrig/teamrig/commit/d453413b861f1c4b2b51c85a8acf5eaec338348b))
* **hooks:** a refused gh run rerun names teamrig ci rerun (T5063) ([341d4d6](https://github.com/teamrig/teamrig/commit/341d4d6ab3d118849c32f966e7183675d8661bf5))
* **interface:** the served interface is 1.9, the minor that adds the steps document (T5004) ([1a29f70](https://github.com/teamrig/teamrig/commit/1a29f70b3cdc999651c1deb1b1d077cbdbbd54a3))
* **issues:** a tracker's list may take the import scope and name the team's people (T5013) ([ac4d158](https://github.com/teamrig/teamrig/commit/ac4d1582f3c3dadd17245eea9b20e354be1a12b1))
* **jira:** a scoped list searches only the team's and the labelled issues, and reads held ones by key (T5013) ([ce8513d](https://github.com/teamrig/teamrig/commit/ce8513ddfa392f7a72d75bb3f4d73fe83b1c0300))
* **meeting:** the agenda's STEPS block lists each step the person must take and what they type (T5004) ([ea76e5e](https://github.com/teamrig/teamrig/commit/ea76e5e8d8e21ebd6a67d8128cfe62fe6d31758e))
* **permissions:** a route line may pipe into one read-only filter, and teamrig's reads are a route of their own (T5070) ([68a11ad](https://github.com/teamrig/teamrig/commit/68a11adc5ebe7ffcaaa5da49d3ebf22d143a8f1e))
* **permissions:** a route line's raw scan lets a # through inside a bare owner/name#number word (T5070) ([395b53c](https://github.com/teamrig/teamrig/commit/395b53c680624a7785010b8d4fb5c4a92f5e95cf))
* **permissions:** teamrig pr approve and merge are a sanctioned route for the session's own landing approvers (T5070) ([14f1914](https://github.com/teamrig/teamrig/commit/14f1914f2d1001d601327b5b71657b5801a1325b))
* **pr:** approve and merge carry an approval to the same commits rebased onto a newer base (T5117) ([212ea1a](https://github.com/teamrig/teamrig/commit/212ea1a13c9b52c61f158fd9ca3bca15ba288de7))
* **read:** teamrig read steps serves the steps the person must take, for a reader's run button (T5004) ([34cbfbc](https://github.com/teamrig/teamrig/commit/34cbfbcf3a99430797cc04748264721eb3769c38))
* **refresh:** a refresh state records a compaction held back for it (T4119) ([ff9f733](https://github.com/teamrig/teamrig/commit/ff9f7337c6e1249d979bc5e87b9b7f6eace5ace8))
* **release:** a publication to a branch not made yet starts from its seed branch (T5133) ([b41359e](https://github.com/teamrig/teamrig/commit/b41359e27d7ee07ed0e97d4c5892c2d9dad22860))
* **release:** the channels clock says when stable last moved (T5133) ([caa51b5](https://github.com/teamrig/teamrig/commit/caa51b598b3de2861d629afce66fa86a7bb0a12d))
* **release:** the promote command fast-forwards stable to a soaked preview release, or a hotfix tag the lead approved (T5133) ([7e53db7](https://github.com/teamrig/teamrig/commit/7e53db71b4422e3c1092a97ede83280b9dce9c19))
* **release:** the release channels' clock, one preview release per slot (T5133) ([cc6634c](https://github.com/teamrig/teamrig/commit/cc6634ccb851118fdc28aeb0e4bb1612fa79bf9c))
* **release:** the release merge gate holds a second preview release in one slot (T5133) ([1632707](https://github.com/teamrig/teamrig/commit/1632707311dd86432b121681bf3eb794631ce5fc))
* **release:** the release slot command says when to run ci on a held release head (T5133) ([4fc4140](https://github.com/teamrig/teamrig/commit/4fc41401d5039691520da958a1c6eeab4f4379d6))
* **requirements:** name a git older than 2.36 once, up front ([#1566](https://github.com/teamrig/teamrig/issues/1566)) ([6e3efc4](https://github.com/teamrig/teamrig/commit/6e3efc4fd3ff52c2764054135fae8f075bf39571))
* **restore:** a port onto the user's PATH, the registry on Windows and a shell block elsewhere (T5095) ([f0b5144](https://github.com/teamrig/teamrig/commit/f0b514409f253d23e07caf02b28651865443cce4))
* **restore:** a session start puts teamrig on the user's PATH, so it runs from any terminal (T5095) ([89d5361](https://github.com/teamrig/teamrig/commit/89d53611cb1b96c4826abb9108da169ccb943fe1))
* **restore:** teamrig launchers for the kit home bin folder that find the installed CLI (T5095) ([63c44b2](https://github.com/teamrig/teamrig/commit/63c44b2e0060d3033ff154128452c8585fc68f33))
* **restore:** the session start that puts teamrig on the user's PATH says so once (T5095) ([ff58b41](https://github.com/teamrig/teamrig/commit/ff58b413dbce06e5f55fa960d2c51c4aed44d049))
* **rules:** rule 8 says p0 and blocker work are never budget-held (T4388) ([a5ddcd3](https://github.com/teamrig/teamrig/commit/a5ddcd3a3d5793e541d035ebd59c68daded74d11)), closes [#2269](https://github.com/teamrig/teamrig/issues/2269)
* **secret-guard:** a line asking teamrig's git credential helper for a key is a credential read (T5104) ([eb4637a](https://github.com/teamrig/teamrig/commit/eb4637a81d2745235a15c4205ca9dd05aa146d2b))
* **sessions:** a host-wide record of the session a person last typed in (T5101) ([a4b4a14](https://github.com/teamrig/teamrig/commit/a4b4a1435b8ce010eec145e38157dbaca0461ee3))
* **skills:** ship-change, landing a change through one branch and one change request (T4911, T4909) ([04054d4](https://github.com/teamrig/teamrig/commit/04054d4ceb477a4cacc3d500922979f2b0ce6941))
* **stamp:** a Made-by trailer names the program, model and effort that made a commit (T4869) ([501596c](https://github.com/teamrig/teamrig/commit/501596ca990ef48ed317e8bfab356dd07bed46e8)), closes [#2110](https://github.com/teamrig/teamrig/issues/2110)
* **stamp:** teamrig stamp commit adds the Made-with and Made-by trailers to a commit message, for a commit-msg hook (T4869) ([80dddd5](https://github.com/teamrig/teamrig/commit/80dddd5f4f3f52ae668b72f92025b0cc9be36f3d)), closes [#2110](https://github.com/teamrig/teamrig/issues/2110)
* **steps:** a ledger of the backups steps take, the only files their cleanup removes (T5004) ([6e9c023](https://github.com/teamrig/teamrig/commit/6e9c02366de0d13b87c1eb3de7fccdfe01597292))
* **steps:** the lead's start names each step the person must take and what they type (T5004) ([7f8df46](https://github.com/teamrig/teamrig/commit/7f8df465f103fa4e0452f50eb4e196fe42d1bafd))
* **steps:** the lead's start removes the step backups kept past steps.backupDays, default 7 (T5004) ([e596697](https://github.com/teamrig/teamrig/commit/e59669737be7ba854bbde09407667cd982272716))
* **steps:** the steps teamrig needs its person to take, in plain words, starting with the config format update (T5004) ([f9e2332](https://github.com/teamrig/teamrig/commit/f9e2332975d5daa6530fb040d435ee52850dd394))
* **sync:** an automatic import holds the adds of a new or wider scope until a person takes it (T5013) ([56bcac5](https://github.com/teamrig/teamrig/commit/56bcac58e854860ebb2661af8c3d1527b7dcdb3f))
* **sync:** an import scope model with its caps, the same for every tracker (T5013) ([15156a7](https://github.com/teamrig/teamrig/commit/15156a7f99089eba3ec2e6d71be41fc2a2657cca))
* **sync:** another tracker's import reads only its scope, holds its active tasks' issues and caps its adds (T5013) ([4247a19](https://github.com/teamrig/teamrig/commit/4247a19a5fcdb1ee020342e82adfac82e2e10d1e))
* **ui:** teamrig ui --mode shows the UI in this terminal, a window of its own or both (T5105) ([03bf15e](https://github.com/teamrig/teamrig/commit/03bf15e513a3336a6c3af40ed69e72ac54edb537))
* **ui:** teamrig ui runs teamrig-pane 0.81.0's released UI, pinned by its sha256 (T5046) ([51e08fe](https://github.com/teamrig/teamrig/commit/51e08fe7740d4f9a2a44f09744c1c813d0afa5b7))
* **ui:** teamrig ui runs teamrig-pane 0.82.0's released UI, pinned by its sha256 (T5101) ([3d81402](https://github.com/teamrig/teamrig/commit/3d81402ddc4b196b589ff2cb13d08585caf18c39))
* **update:** the update band names the release channel its version came on (T5133) ([2a0538a](https://github.com/teamrig/teamrig/commit/2a0538a1f410e49eea60ea263f9d83e68fc3fdc1))
* **worktree:** worktree add makes teamrig git's credential helper for an origin whose owner has a saved key (T4897) ([7d4a34d](https://github.com/teamrig/teamrig/commit/7d4a34ddcb9906edbb532c7d9b97d20eb9dd754f))


### Bug Fixes

* **budget:** a p0 waiting on an answered approval goes on past the daily stop (T4388) ([fcdc1fe](https://github.com/teamrig/teamrig/commit/fcdc1feea66bf1c6f3ffb2dd14f8876e6bc9d190)), closes [#2269](https://github.com/teamrig/teamrig/issues/2269)
* **budget:** a team teamrig budget names held for the day caps its sessions at p0 ([#1737](https://github.com/teamrig/teamrig/issues/1737)) ([adb08f1](https://github.com/teamrig/teamrig/commit/adb08f1ddcb4e35e2c0765bd0cf7d221d80ad2eb))
* **budget:** the status line's pace line after a reset inside the week starts at the use the reset left (T4885) ([7eec55e](https://github.com/teamrig/teamrig/commit/7eec55e36acae26a53c7882a76fba73e88ec89d9))
* **ci:** a light pre-push proof of a change to the gate runs every check ([#1825](https://github.com/teamrig/teamrig/issues/1825)) ([c14acb5](https://github.com/teamrig/teamrig/commit/c14acb59a28a7fdcf842c66349806b394123d8b5))
* **ci:** the short checks run only the changed specs npm test runs, leaving out the plugin's mod specs (T4694) ([1d3d87c](https://github.com/teamrig/teamrig/commit/1d3d87c64c94e78b9a17898d7c1c3bcb7de06e1a)), closes [#1942](https://github.com/teamrig/teamrig/issues/1942)
* **claude-code:** a session start passes the first prompt after -- and refuses a resume id read as a flag (T5074) ([9cd21ad](https://github.com/teamrig/teamrig/commit/9cd21ad20f5fe57bfe450a8fdfeac5bd0ea5f18f))
* **cli:** a settings writer's refusal names a host's hooks, which setup hooks writes (T4753) ([075e265](https://github.com/teamrig/teamrig/commit/075e26538ce40628f894d6c7d18edd6e0016ea2e))
* **cli:** teamrig git-credential refuses any flag, as git passes none (T4897) ([59622cd](https://github.com/teamrig/teamrig/commit/59622cda4f9b75acb2f4fe015176f4af8d2c2b14))
* **codex:** Codex CLI's launch arguments keep the prompt behind -- and refuse a resume id read as a flag (T4753) ([c1a6e45](https://github.com/teamrig/teamrig/commit/c1a6e459e25848e110f272a2bedcb5169a0ca2ef))
* **config:** the dropped large-window key's notice names refresh.contextTokens as the one to raise (T4083) ([a20d037](https://github.com/teamrig/teamrig/commit/a20d0370233bdc29e8cacd876d34c46bd6f4d30d))
* **delivery:** a line shell holds its byte cap when the output and its marker arrive in one chunk (T5031) ([bb71f51](https://github.com/teamrig/teamrig/commit/bb71f5110196ce448f26bd29228e40e514c7314e))
* **delivery:** the Windows sweep opener runs on every OS's specs, so tree-kill keeps its function floor on Linux (T5031) ([1568586](https://github.com/teamrig/teamrig/commit/156858658703f2b0f825f713abd233d7dd516955))
* **docs:** the table check ends a table at a line that starts another block, and skips comments and indented code ([#1828](https://github.com/teamrig/teamrig/issues/1828)) ([e54d5aa](https://github.com/teamrig/teamrig/commit/e54d5aa3ea2bd5d623375f791d11ccd8357fe34f))
* **github:** ci rerun reads the run first and starts only the failed jobs of a failed run of a safe event, before its third attempt (T5063) ([96d8697](https://github.com/teamrig/teamrig/commit/96d869716051e6588a3a8ad2b3527f0295b4f82f))
* **git:** teamrig's git runs never prompt for a key (T4897) ([6f8086e](https://github.com/teamrig/teamrig/commit/6f8086eb6e57755b93af3c3518f66f9bc159d2fa))
* **pr:** a carry hashes each file of a commit as one record and refuses a commit the host shows with no files (T5117) ([f51737d](https://github.com/teamrig/teamrig/commit/f51737d9ccafe411d7ef2f5a688e180ffa163ed2))
* **pr:** pr merge reads a head's check runs when GitHub answers its check rollup null (T5164) ([9cec78a](https://github.com/teamrig/teamrig/commit/9cec78aa6a7c6af925260d0626227e4301308925))
* **push-guard:** arithmetic counters need a lower-case letter, bash sets some names itself ([#1203](https://github.com/teamrig/teamrig/issues/1203)) ([34b1d99](https://github.com/teamrig/teamrig/commit/34b1d991924d96044b4290d7be58a96c6fe5a4e1))
* **push-guard:** arithmetic that only reads counters leaves a line's bindings clear ([#1203](https://github.com/teamrig/teamrig/issues/1203)) ([ee72189](https://github.com/teamrig/teamrig/commit/ee721898b288f8f18ff6b9cd9fadaad4ed67190f))
* **refresh:** an automatic compaction is held back once per tab for the refresh, so a tab whose restart never came still restarts (T4119) ([665d613](https://github.com/teamrig/teamrig/commit/665d6138f8dbe6fd3588e5b4c6e90a527dbcaad3))
* **refresh:** one restart threshold for every window; config version 10 drops refresh.largeWindowContextTokens (T4083) ([bbc3418](https://github.com/teamrig/teamrig/commit/bbc34183b4340e11212036e981e5105214134d66))
* **restore:** the cmd shims find node on the PATH alone, never in the current folder (T5095) ([4420449](https://github.com/teamrig/teamrig/commit/4420449c5bcd072e8b631a2a95256b4b71144e63))
* **restore:** the shell block puts the teamrig folder last on the PATH and replaces a torn block whole (T5095) ([ee32d23](https://github.com/teamrig/teamrig/commit/ee32d234a7b4a9b3f8c43b926190c3c725cfd0cf))
* **setup:** a team split copies cliOnPath to the child team (T5095) ([7116365](https://github.com/teamrig/teamrig/commit/7116365519c803c5156039bcc38df9026d312dfe))
* **ship:** merge --release carries the approval of a release head to the head its release tool wrote again (T5117) ([5233355](https://github.com/teamrig/teamrig/commit/523335579a82883c580192cb69d4d12db177f634))
* **ship:** the CI wait reads the checks again up to 4 no-answer reads in a row ([#1234](https://github.com/teamrig/teamrig/issues/1234)) ([e26a727](https://github.com/teamrig/teamrig/commit/e26a72714402d797b28cac260acf7eb23d923797))
* **statusline:** other tabs name the open meeting, never held ([#1675](https://github.com/teamrig/teamrig/issues/1675)) ([f6f72b7](https://github.com/teamrig/teamrig/commit/f6f72b7fd01374d98a9d47772e7885489212a913))
* **steps:** steps run's preview says start removes the backup after steps.backupDays, not only the step's next run (T5004) ([eb41341](https://github.com/teamrig/teamrig/commit/eb41341d7b3ead2d7929782f28631256c5b58edc))
* **steps:** the backup ledger removes only a plain file in the backups folder with its step's backup name; other rows are left, dropped and named (T5004) ([4674f6e](https://github.com/teamrig/teamrig/commit/4674f6ea372176c31dbd6fd2d92577c1f01cc9f8))
* **test:** temp repos run no background git maintenance, which raced copyFrom (T5182) ([7ed769e](https://github.com/teamrig/teamrig/commit/7ed769ee25f6c0a46e27dbb915472278d350c0de))
* **update:** the update notice reads a git-subdir plugin's version on the branch it installs (T5133) ([a92ca65](https://github.com/teamrig/teamrig/commit/a92ca659109b3caa1bf48554e95b19c92af9462a))
* **worktree:** worktree add refuses to wire the git helper when node runs with an option that loads code (T4897) ([2666311](https://github.com/teamrig/teamrig/commit/2666311e334d03c549c2c74c9c53e4ebee1822fb))


### Performance Improvements

* **ci:** the coverage gate runs a test file a core at once on a CI runner, which has its VM alone (T5027) ([ab9c7c0](https://github.com/teamrig/teamrig/commit/ab9c7c01970ac478f8d57f6845a7b56dbc509f6a))
* **delivery:** a Windows tree kill lists and kills through one PowerShell per sweep (T5031) ([6dafdf4](https://github.com/teamrig/teamrig/commit/6dafdf4624f0222d28c6d1d1223830a18c2cbf77))
* **delivery:** the Windows kill reads each start from the held handle, with no CIM query of its own (T5031) ([3f4e6dd](https://github.com/teamrig/teamrig/commit/3f4e6dd0f7cefe1b31064b5dfded63b1c6ad5c93)), closes [#2242](https://github.com/teamrig/teamrig/issues/2242)

## [0.504.0](https://github.com/teamrig/teamrig/compare/teamrig-v0.503.0...teamrig-v0.504.0) (2026-11-22)


### Features

* **cli:** a run's output says when its stdout reader is gone ([#1983](https://github.com/teamrig/teamrig/issues/1983)) ([479a8b5](https://github.com/teamrig/teamrig/commit/479a8b5fbb63735b87280ba7d95081368f51f823))
* **cli:** teamrig events --json follows the documents and names the ones that moved ([#1983](https://github.com/teamrig/teamrig/issues/1983)) ([5ae579a](https://github.com/teamrig/teamrig/commit/5ae579a5f02f32dfdffb6896d18404d27e7bb9d5))
* **cli:** teamrig events follows history only with --task, and takes read's --task and --range ([#1983](https://github.com/teamrig/teamrig/issues/1983)) ([7ba47f5](https://github.com/teamrig/teamrig/commit/7ba47f522a4500108986dac91e3ed3af2d6ef558))
* **host:** the session launcher port names the host's program and spells the arguments that start a session (T4749) ([8f2d9e6](https://github.com/teamrig/teamrig/commit/8f2d9e643ee555053284a7e123f99e724032a9f6))
* **host:** the session launcher port reads a fork and a background job from a command line (T4749) ([a327eda](https://github.com/teamrig/teamrig/commit/a327eda0f474241ccf81c8c6110133b8ef483a77))
* **host:** the session launcher port reads where a session ran, and the restore reopens only what it calls a tab (T4749) ([ceadd5f](https://github.com/teamrig/teamrig/commit/ceadd5f112b840a8a6dacfcfaba8ae9436a6f0f1))
* **interface:** the event frames hello and changed, as interface 1.7 ([#1983](https://github.com/teamrig/teamrig/issues/1983)) ([4a154cf](https://github.com/teamrig/teamrig/commit/4a154cfd7ebbce187bc6fec3f5b83af84fa95429))
* **interface:** the served interface is 1.6, the minor that adds the task fields the pane folded itself ([#2058](https://github.com/teamrig/teamrig/issues/2058)) ([2beb01a](https://github.com/teamrig/teamrig/commit/2beb01a51f206b3ffd37a5481e6c79e844aabb24))
* **meeting:** decisions.ownMeetingTeams leaves a team that meets the owner itself out of its parent's DECISIONS ([#1430](https://github.com/teamrig/teamrig/issues/1430)) ([7e2c09f](https://github.com/teamrig/teamrig/commit/7e2c09fb802739ad123c0e74701ab02cb0405004))
* **owner:** owner decide and owner later answer a card from the pane's Decisions tab (T4078) ([7a3a619](https://github.com/teamrig/teamrig/commit/7a3a619205cac2bd704a1398d1c6845af0e49ffb))
* **read:** export a decision card's security line, verdictIsCurrent and printable ([#1656](https://github.com/teamrig/teamrig/issues/1656)) ([5ddbbb5](https://github.com/teamrig/teamrig/commit/5ddbbb5a3965635e3fd74cfd9c1ef0209e4ddf65))
* **read:** sessions serves each team's week, its own part of the account's week ([#2058](https://github.com/teamrig/teamrig/issues/2058)) ([6761f65](https://github.com/teamrig/teamrig/commit/6761f65ac820b53f56c68da7593afa67d6e93cb5))
* **read:** tasks serves retired, the count of finished tasks left to the archive; interface 1.8 ([#2058](https://github.com/teamrig/teamrig/issues/2058)) ([946f6b4](https://github.com/teamrig/teamrig/commit/946f6b4d78f58a36165c46c1c05144cad4f5bfa4))
* **read:** the tasks document serves each task's card, size base, prep marker, goal mark, cut description and its start and wait times ([#2058](https://github.com/teamrig/teamrig/issues/2058)) ([afebceb](https://github.com/teamrig/teamrig/commit/afebcebd50071c477f127168275a3b6096c1dfa2))
* **register:** a leader marks a task --exempt, which a held session still wakes for (T4948) ([08200e2](https://github.com/teamrig/teamrig/commit/08200e2b18682c14a699cbfb9969ae3ad1949f70))
* **ship:** catch up a release head main moved past only by commits its changelog hides (T5055) ([f8505f2](https://github.com/teamrig/teamrig/commit/f8505f2b4a8afdc159480ac3b1775a49d5e41cfd))
* **time:** read in-&lt;n&gt;h, tomorrow and monday as a later time on the team's clock (T4078) ([79107a6](https://github.com/teamrig/teamrig/commit/79107a63f7d6442d91a1293279d20d62ddba4df3))
* **ui:** teamrig ui runs teamrig-pane 0.80.0's released UI, pinned by its sha256 (T4761) ([671281f](https://github.com/teamrig/teamrig/commit/671281f33838e5d5909e328cbef664e8ae076ba7))


### Bug Fixes

* **idle:** a quiet time never reads negative ([#1737](https://github.com/teamrig/teamrig/issues/1737)) ([476e1de](https://github.com/teamrig/teamrig/commit/476e1deead4dbfc9aa2f224c7c096f58bb70cb8d))
* **meeting:** ownMeetingTeams leaves only DECISIONS and DEDICATED, the parent keeps those teams' LATE, INCIDENTS, LATER and DONE rows ([#1430](https://github.com/teamrig/teamrig/issues/1430)) ([92b14ca](https://github.com/teamrig/teamrig/commit/92b14ca26b10fee84c8835d0b3f88e0285d7ed0a))
* **push-guard:** held text raises a gated doubt only where bash can read it again ([#1471](https://github.com/teamrig/teamrig/issues/1471)) ([fc20d7f](https://github.com/teamrig/teamrig/commit/fc20d7f2399a759425ab2df4baea408a864b0103))
* **push-guard:** read in-place options by their accepted prefixes, and a sourced file as defining any name ([#1471](https://github.com/teamrig/teamrig/issues/1471)) ([30c667e](https://github.com/teamrig/teamrig/commit/30c667e72e4cdd5649a041e54cf8935666ca878f))
* **push-guard:** read perl and ruby -di and BSD sed -I as in-place edits ([#1471](https://github.com/teamrig/teamrig/issues/1471)) ([9622486](https://github.com/teamrig/teamrig/commit/9622486aa38616b79e6fba50ff01612dd96d21fb))
* **queue:** a --small step's purpose names it small, not heavy ([#1511](https://github.com/teamrig/teamrig/issues/1511)) ([c088d1a](https://github.com/teamrig/teamrig/commit/c088d1ae68bddf41ae4967ac1687b66bee30f693))
* **queue:** a step taking back its share keeps its arrival place over class turns (T4196) ([696ec67](https://github.com/teamrig/teamrig/commit/696ec67a3c6740d8fda2e48612d6fd55566d9400))
* **secrets:** specs give real git room past the guard's timeouts ([#1261](https://github.com/teamrig/teamrig/issues/1261)) ([03e5a09](https://github.com/teamrig/teamrig/commit/03e5a090d593983d3ad0be0449d53e8f65aa8f70))
* **ship:** merge --release catches up a head main moved past only by hidden commits (T5055) ([5696b60](https://github.com/teamrig/teamrig/commit/5696b603a83982718272ee6e66829b244875d9f3))
* **wake:** a held session still wakes for a task another session waits on (T4948) ([37c2b70](https://github.com/teamrig/teamrig/commit/37c2b7041da19ddf213d65e87f7956f4ad5b17ee))
* **wake:** the rush poke hands the wait on the unfinished task a started one is planned after ([#1516](https://github.com/teamrig/teamrig/issues/1516)) ([5f3c379](https://github.com/teamrig/teamrig/commit/5f3c379886592200e8331473c29bbf43d973513a))
* **wake:** the rush poke skips a task planned after an unfinished one ([#1516](https://github.com/teamrig/teamrig/issues/1516)) ([523b3bd](https://github.com/teamrig/teamrig/commit/523b3bd2f7067610d792279d12b122f782c10352))


### Performance Improvements

* **read:** plan's revision is its files' stamps alone, so a follower's pass parses no usage ([#1983](https://github.com/teamrig/teamrig/issues/1983)) ([196a058](https://github.com/teamrig/teamrig/commit/196a058c2cef51dbbb53df9d1736ae3010c35a74))

## [0.503.0](https://github.com/teamrig/teamrig/compare/teamrig-v0.502.0...teamrig-v0.503.0) (2026-11-22)


### Features

* **audit:** audit refuses a hand step file that runs gh or a remote git command on the human's login (T4896) ([8bd9ca5](https://github.com/teamrig/teamrig/commit/8bd9ca5c3c01d9decb2be38c491537c616d5c8ce))
* **budget:** the status snapshot keeps the session's effort and the host's version (T4869) ([bf77066](https://github.com/teamrig/teamrig/commit/bf77066cce01f90e53d3936b569f0035435fbc4c)), closes [#2110](https://github.com/teamrig/teamrig/issues/2110)
* **cli:** check --new prints only the flags new since the session's last start or check --new (T2536) ([8fec5db](https://github.com/teamrig/teamrig/commit/8fec5db1b73758bf4dce314bbcb52df9b8075d04))
* **cli:** teamrig pr approve and pr merge land a lead-approved pull request at its head (T4817) ([46db904](https://github.com/teamrig/teamrig/commit/46db90444db6ad611ddfa40c27461cc0a649acf3))
* **cli:** trackerOf builds a connector's tracker alone, so a tracker with no code host serves the issue commands (T4912) ([ab20e62](https://github.com/teamrig/teamrig/commit/ab20e62760dea0be2662d8df0fbe55fc44cb6d88))
* **cli:** trackerPortsOf builds a tracker with its places and refs, for another tracker's import (T4912) ([bdfede0](https://github.com/teamrig/teamrig/commit/bdfede07b90cdb8d4e1c04154fc7690b8d9d0e02))
* **config:** a launch model is any model name, checked against the host's models where it is used (T4750) ([4d36b9f](https://github.com/teamrig/teamrig/commit/4d36b9f526c027dc3039f27c24cb098b1ed268ca)), closes [#1988](https://github.com/teamrig/teamrig/issues/1988)
* **conformance:** a models contract, bound to the Claude Code adapter (T4750) ([e21df07](https://github.com/teamrig/teamrig/commit/e21df07edc4d9f317629cf4cca7e78ff66d5f177)), closes [#1988](https://github.com/teamrig/teamrig/issues/1988)
* **conformance:** a steps contract, bound to the Claude Code adapter (T4750) ([365c9f6](https://github.com/teamrig/teamrig/commit/365c9f6c76c00817e13f12b56bbf2b7e11532e4d)), closes [#1988](https://github.com/teamrig/teamrig/issues/1988)
* **connectors:** codehost.pr-land names landing a lead-approved pull request, GitHub's alone (T4817) ([da2c11e](https://github.com/teamrig/teamrig/commit/da2c11e0e4f164e1f71e9a4f67d7cb44872327fd))
* **core:** a program run can take its standard input from the request (T4756) ([c6be7b7](https://github.com/teamrig/teamrig/commit/c6be7b78650de8508e11d8167966766c0e8e8c51))
* **github:** the host reads, approves and lands one pull request pinned to its head (T4817) ([aafa9db](https://github.com/teamrig/teamrig/commit/aafa9db07d9ec8864e6578d37df5ea09920dd07b))
* **host:** a models port: the names a host takes, the lead's default and the steps that switch a session (T4750) ([63771a8](https://github.com/teamrig/teamrig/commit/63771a8f239e2067128003ca70beabb1c23eb690)), closes [#1988](https://github.com/teamrig/teamrig/issues/1988)
* **host:** a steps port: the reload, exit, resume and update steps a host's person types (T4750) ([240279f](https://github.com/teamrig/teamrig/commit/240279f54ea6b29ac9b9af2fda48b3857b182af1)), closes [#1988](https://github.com/teamrig/teamrig/issues/1988)
* **host:** the session launcher names the host program and tells an effort its environment forces (T4869) ([8f2a2ff](https://github.com/teamrig/teamrig/commit/8f2a2ff077886ba2a855beb72796e855823127c8)), closes [#2110](https://github.com/teamrig/teamrig/issues/2110)
* **interface:** the served interface is 1.5, the minor that adds the plan's ownerCards ([#2058](https://github.com/teamrig/teamrig/issues/2058)) ([1d75168](https://github.com/teamrig/teamrig/commit/1d75168939f20e7f084d321cee17cd7ad7325f63))
* **jira:** a connector reads and writes its own issue refs; Jira's are jira:ENG-12 on its config's site (T4912) ([9622e56](https://github.com/teamrig/teamrig/commit/9622e5607e653d1b4fdfa3f95d09722d582334d7))
* **open:** a new or resumed session's environment drops the session variables its host names and keeps that host's login (T4749) ([b54b52b](https://github.com/teamrig/teamrig/commit/b54b52b5d4c6ac48fa74d89ba4b242c494d8e400))
* **plugin-api:** a connector names its config's targets; Jira's are &lt;site&gt;/&lt;project key&gt; (T4912) ([71743db](https://github.com/teamrig/teamrig/commit/71743db2405871248b0b7931f6e28dcf7792fe5a))
* **plugin-api:** a connector's ref codec builds its issue's page, Jira's on its config's site (T4912) ([4647d5b](https://github.com/teamrig/teamrig/commit/4647d5b17cccf9f11c8e280fb95319d53f31b1fe))
* **ports:** the launcher port names what a child may inherit of a host's session variables (T4749) ([493a49a](https://github.com/teamrig/teamrig/commit/493a49a1365edfa5338c59893faa24efbb6fbbe4))
* **ports:** the launcher port tells a session's own process (T4749) ([43b05b8](https://github.com/teamrig/teamrig/commit/43b05b8ef0cf8bbf72a6da414ed8dc44744890d1))
* **read:** the plan document serves each session's cards on the owner, as teamrig meet asks them ([#2058](https://github.com/teamrig/teamrig/issues/2058)) ([b403ce3](https://github.com/teamrig/teamrig/commit/b403ce349a627a57fb89f8337e911d73b6fcee32))
* **register:** each import writes as its own tracker and changes only its own tasks (T4912) ([31b3ae2](https://github.com/teamrig/teamrig/commit/31b3ae25461d17d4c36b9419be326c2378445973))
* **register:** the import sources and their ref prefixes, held to each shipped tracker's declaration (T4912) ([75d7b64](https://github.com/teamrig/teamrig/commit/75d7b64696ce31bcc4c4d272e047659ea06ac44f))
* **show:** several ids in one call, each in full and in order (T2536) ([564069b](https://github.com/teamrig/teamrig/commit/564069ba27c2151dc4eaa14c7cb58bcfd34b2c4a))
* **sync:** an import plans per tracker: its source, refs, name in notes and page as a close's evidence (T4912) ([1d53917](https://github.com/teamrig/teamrig/commit/1d53917716ce33dddce3246fc721c8b8d43de3c1))
* **sync:** issue sync imports the team's other trackers, Jira first, as their own source (T4912) ([30f1874](https://github.com/teamrig/teamrig/commit/30f1874c69d7174c680685cb2590622a06ec8193))
* **terminals:** a pinned terminal program runs as a private copy of the bytes its sha256 was checked on (T4756) ([96db43a](https://github.com/teamrig/teamrig/commit/96db43afc7864dcf7c8d5f955eb7cdb94f12dd5a))
* **terminals:** a terminal protocol client serves the terminal port over JSON-RPC, held to the terminal contract (T4756) ([5ab194f](https://github.com/teamrig/teamrig/commit/5ab194f0629fbf527ff32a9c7de08c5f0891423e))
* **ui:** a released UI written against an interface this teamrig does not serve is refused before install (T4761) ([ac7745f](https://github.com/teamrig/teamrig/commit/ac7745fb8fbb8ba368358c1caf7160886ca49e4d))


### Bug Fixes

* **cli:** pr merge refuses unless every check on the head passed, read with its stand, since an admin token may bypass the branch's rules (T4958 C3) ([a22d63b](https://github.com/teamrig/teamrig/commit/a22d63b45fd0134041684fda44506a91efde425a))
* **cli:** teamrig pr approve and pr merge take only the full head sha, in --head and in the approval note, compared exactly (T4958 C1) ([122adfa](https://github.com/teamrig/teamrig/commit/122adfae6c053307ce5996b28a00cdfe767891db)), closes [#2194](https://github.com/teamrig/teamrig/issues/2194)
* **connectors:** pr approve's review body says it is automated and the team lead reviewed the head, naming no session (T4958 C2) ([cb070a1](https://github.com/teamrig/teamrig/commit/cb070a172ff38d31018f60fb11d500a1a9c7354d))
* **jira:** a project on a site other than connectors.jira.site is refused before any request (T4912) ([998bd9a](https://github.com/teamrig/teamrig/commit/998bd9ade239026b6dadad1bae2bf998ca3def3c))
* **register:** answerNamesFullHead types the shas it finds, so an answer with none still type-checks (T4958 C1) ([9b5956f](https://github.com/teamrig/teamrig/commit/9b5956fe944570829b48d75a0fce10c4f6f11c4b))
* **ship:** the renamed-callers gate measures renames from the merge-base, not main (T4956) ([5d573c9](https://github.com/teamrig/teamrig/commit/5d573c993d547db89ca1992aba4b11b95891d275))
* **sync:** a tracker that gives an issue no page closes its task with no evidence (T4912) ([f0f6fda](https://github.com/teamrig/teamrig/commit/f0f6fda644b261dd9592befe01d7c861fee72266))

## [0.502.0](https://github.com/teamrig/teamrig/compare/teamrig-v0.501.0...teamrig-v0.502.0) (2026-11-21)


### Features

* **gh:** teamrig gh runs one gh call on the key saved for the owner it reaches (T4897) ([fa2b741](https://github.com/teamrig/teamrig/commit/fa2b741afb228e3f28e9824a0f60bd81ab18015b))


### Bug Fixes

* **cli:** gh sync and gh migrate keep their rename hint now that gh is a command (T4897) ([b8a509b](https://github.com/teamrig/teamrig/commit/b8a509b02542a5c09a30c2b4f54d53544da29991))

## [0.501.0](https://github.com/teamrig/teamrig/compare/teamrig-v0.500.0...teamrig-v0.501.0) (2026-11-21)


### Features

* **check:** BLOCKER-OPEN flags a blocker still unfixed past register.check.blockerOpenAfterHours (T4329) ([4e82d38](https://github.com/teamrig/teamrig/commit/4e82d38c7997df4095a62d92adc86dbcfe79cc16))
* **cli:** a connector's state lives in its own folder, state/connectors/&lt;id&gt; (T4766) ([08d02af](https://github.com/teamrig/teamrig/commit/08d02afc1ece08f13ae25c9af32c588add9dde5e))
* **cli:** a run is an agent's by any shipped host's mark, and untold where its host names none (T4749) ([8e6947a](https://github.com/teamrig/teamrig/commit/8e6947ae2444d744e47ed6e5d63d4b0058b3793c))
* **cli:** a settings writer's write asks the host who runs it (T4749) ([fa6ca7a](https://github.com/teamrig/teamrig/commit/fa6ca7ac8a4405864602b9205e684af75aef363e))
* **cli:** a tab's id comes from the host, for the inbox bind, queue, withdraw, worktree remove and the write gate (T4749) ([e487888](https://github.com/teamrig/teamrig/commit/e4878883f992e0762ecc46af3916f736eca60654))
* **cli:** each issue command hands its connector the team's section under the connector's id (T4766) ([54e9998](https://github.com/teamrig/teamrig/commit/54e99984b740d75914add1c1e4e6890106375a77))
* **cli:** TEAMRIG_CONNECTOR_&lt;ID&gt;=off turns any connector off on a machine, GitHub's older switch kept (T4766) ([66a2053](https://github.com/teamrig/teamrig/commit/66a20535d8cbf8e4f487be611ae0cae0c7cd2b80))
* **cli:** the owner's acts, the slash command, the inbox rebind and a host job's line ask the host who runs them (T4749) ([39b8a01](https://github.com/teamrig/teamrig/commit/39b8a01699cd96ebee1d3b4526bce852c8b00dab))
* **config:** a connectors map gives each connector its own section, kept as written (T4766) ([52facab](https://github.com/teamrig/teamrig/commit/52facaba1e5cae9e357fb7e138aa7c73db2242c6))
* **config:** wake.maxGapMinutes, the gap between wakes once five tasks are due (T4852) ([b410ed6](https://github.com/teamrig/teamrig/commit/b410ed6ec52f811f88aadf4361b40c7a39e1bbb8))
* **exec-guard:** the guard holds every shipped host's session variables, and the running host's (T4749) ([0ae3d1b](https://github.com/teamrig/teamrig/commit/0ae3d1bb8100835dd7b13c1c48b8141a537cc7f2))
* **host:** the launcher port hands a run its host's session variables and the session id (T4749) ([053465f](https://github.com/teamrig/teamrig/commit/053465f51e65f0e6ffdc4d2974939880d9116d95))
* **inbox:** a line naming p0 work no longer wakes on its own; only a blocker does (T4329) ([b3a7d88](https://github.com/teamrig/teamrig/commit/b3a7d88c5835f0c6b17474e6342eed5bf44d9f76))
* **jira:** the connector reads its config section: site, projects, and the type a new issue opens as (T4766) ([df5b2b5](https://github.com/teamrig/teamrig/commit/df5b2b54ba46aca4fc5dee798d21470c4bbf94ca))
* **plugin-api:** a connector reads its own config section, and declares the keys it takes (T4766) ([e93dbe6](https://github.com/teamrig/teamrig/commit/e93dbe615722b35536599c35ffea4ddb74eb6332))
* **plugin-api:** a host declares its session variables, and one naming no mark of an agent's run does not load (T4749) ([f5980a6](https://github.com/teamrig/teamrig/commit/f5980a6afa8f5840181dccfb65fd76355da3ca6f))
* **queue:** a blocker's step goes ahead of earlier p0 steps in the host line (T4329) ([e9a674d](https://github.com/teamrig/teamrig/commit/e9a674da1bce14e0b4af0ba367669142de1229d6))
* **register:** a blocker goes wherever p0 goes: wakes past holds, URGENT, expedite, scale-out (T4329) ([8f2c88f](https://github.com/teamrig/teamrig/commit/8f2c88fdcdebb2987d1e7fb38d6cdae3fb38d9ae))
* **register:** a blocker its owner can take up heads plan order, ahead of a pin (T4329) ([d94b6c8](https://github.com/teamrig/teamrig/commit/d94b6c85b4f414e5704daf17ba58b5bd40334a43))
* **register:** a blocker priority above p0, written as p0 marked blocker (T4329) ([38f988d](https://github.com/teamrig/teamrig/commit/38f988defa47f7bf02cf0e56e0a9bb225d4afc07))
* **register:** a blocker says why and never waits on another task (T4329) ([750afbf](https://github.com/teamrig/teamrig/commit/750afbfee878d630424649dc530b4131aa798723))
* **register:** a session holding a blocker starts no other work until it is fixed (T4329) ([c055f02](https://github.com/teamrig/teamrig/commit/c055f0280a670e88babb309891533733018a1c36))
* **register:** a task made a blocker wakes its owner's leader and the lead at once (T4329) ([c50dd96](https://github.com/teamrig/teamrig/commit/c50dd96856c84e45123e0bbe9f01d01c13278d51))
* **release:** a gate that passes only a green one-commit release pull request, and an App merge pinned to its head (T4712) ([bf9aad2](https://github.com/teamrig/teamrig/commit/bf9aad25854d0faaeec3009ac195e7dc3ab155e2))
* **release:** a release-merge CLI the workflow runs, every value from the environment (T4712) ([9fe604c](https://github.com/teamrig/teamrig/commit/9fe604c4f899086190eede6f0e5d7cd5dab182b5))
* **rules:** a blocker comes first, its owner drops the rest and fixes it now (T4329) ([b0755a7](https://github.com/teamrig/teamrig/commit/b0755a7084032e98b4255e9e81ca583d3bab2421))
* **wake:** the gap between wakes grows with the tasks due, and a blocker skips it (T4852) ([fdd32ab](https://github.com/teamrig/teamrig/commit/fdd32ab32636500f5abd175648cfb866fed82a93))


### Bug Fixes

* **jira:** a missing issue type's line quotes Jira's type names as plain lines, at most ten listed (T4766) ([2fff2c8](https://github.com/teamrig/teamrig/commit/2fff2c83d232e86c718314be7bb24c6113664a22))
* **merge:** a rebase conflict's hint sends a reviewed branch back to itself with a lease, not under a new name (T4907) ([edaf37e](https://github.com/teamrig/teamrig/commit/edaf37e99dbe3721e47f68d641d953728af58968))
* **permissions:** the git-push route takes a lease push of an own task branch back to that same branch (T4908) ([730c4e1](https://github.com/teamrig/teamrig/commit/730c4e17bd07457c930a6d86d4b7ae6defca9fef))
* **queue:** a waiting blocker step keeps its blocker priority when its line request is read again (T4329) ([aa1b1e7](https://github.com/teamrig/teamrig/commit/aa1b1e7fda988a6859ae5b426a4107bcb9423706))
* **ship:** a merge's catch-up rebases the head in place and pushes it to the same branch with a lease (T4907) ([2d4ce1d](https://github.com/teamrig/teamrig/commit/2d4ce1d5830a2ccd5758553dc23c86f9ca35e4e6))
* **ship:** a ship that main moved past ships again on the same branch, and a rerun takes back pushed commits for the lease push (T4907) ([0af6a04](https://github.com/teamrig/teamrig/commit/0af6a0415c150e89e1de45a80f43809428825e29))
* **ship:** the release pull request's check takes one commit, plain files and notes in one block below the title (T4712) ([6181e60](https://github.com/teamrig/teamrig/commit/6181e607b1f21fe08a6ae94e6909ca2349cbfccb))

## [0.500.0](https://github.com/teamrig/teamrig/compare/teamrig-v0.499.0...teamrig-v0.500.0) (2026-11-21)


### Features

* **ci:** count each skill's host and tool words against a baseline that may fall, never rise (T4860) ([a9ea3e5](https://github.com/teamrig/teamrig/commit/a9ea3e590a1acb6d04dbe883d0d4106622de3fc0))
* **cli:** a run asks its host who it is (T4749) ([25e24ae](https://github.com/teamrig/teamrig/commit/25e24ae8a3932396d12ef4594bc6d9c730f524e8))
* **composition:** the run is given every shipped host adapter (T4749) ([5608e5e](https://github.com/teamrig/teamrig/commit/5608e5e9886f0f3e37c1f8d1964d3a16bd97e7af))
* **conformance:** a plugin contract, bound to the Claude Code adapter (T4750) ([fc7d08c](https://github.com/teamrig/teamrig/commit/fc7d08c682f13dfa34370724f8ea8f6bf75376fb)), closes [#1988](https://github.com/teamrig/teamrig/issues/1988)
* **core:** the program runner can cap what one run prints (T4767) ([d63c9f0](https://github.com/teamrig/teamrig/commit/d63c9f084ea4efb8530ac1856dc6b9c9d1195bb9))
* **host:** a plugin port: the plugin list, the marketplace list, the cache and the update steps (T4750) ([31ea5fc](https://github.com/teamrig/teamrig/commit/31ea5fc8120af51a286f283b30864216e70979aa)), closes [#1988](https://github.com/teamrig/teamrig/issues/1988)
* **ports:** the host's paths tell its own secret files (T4749) ([4255113](https://github.com/teamrig/teamrig/commit/4255113947854ba65f34f084f4f3ca794010ebdc))
* **ports:** the host's session launcher port, telling who a run is (T4749) ([e8b2653](https://github.com/teamrig/teamrig/commit/e8b2653a6ed8fdc5bf8957a33b8b9039fcc29c87))
* **queue:** a waiting ship moves its clean tool checkout to the newest main instead of refusing (T4280) ([2b5edda](https://github.com/teamrig/teamrig/commit/2b5eddae0c875360c49da79388e3922248b56376))


### Bug Fixes

* **budget:** the pace line after a reset inside the week starts at the use the reset left (T4864) ([3a4065c](https://github.com/teamrig/teamrig/commit/3a4065cd2b5801151065c9a09c7b5b8bbb444203))
* **secret-guard:** the guard keeps Claude Code's login and prompt history in a moved folder too (T4749) ([5334e33](https://github.com/teamrig/teamrig/commit/5334e33b71932c3964fd861bfd79500650844438))
* **secret-guard:** the guard keeps Claude Code's login in a folder named like its own too (T4749) ([3b3d2cb](https://github.com/teamrig/teamrig/commit/3b3d2cbcc9992973c7fb27b0c538e27b15de8458))
* **ship:** a main move read right after older merges landed in the landing turn is not counted toward the merge's three (T4280) ([bb6648c](https://github.com/teamrig/teamrig/commit/bb6648c260dd337fde2bbe559a5fe2c8c173a96f))

## [0.499.0](https://github.com/teamrig/teamrig/compare/teamrig-v0.498.0...teamrig-v0.499.0) (2026-11-21)


### Features

* **conformance:** a permissions contract, bound to the Claude Code adapter (T4750) ([ba376c1](https://github.com/teamrig/teamrig/commit/ba376c1ad836f16a1652a6e7cb490653ebe8a2ec)), closes [#1988](https://github.com/teamrig/teamrig/issues/1988)
* **delivery:** read the tree a host step runs on, and keep it on its ledger record ([#708](https://github.com/teamrig/teamrig/issues/708)) ([04b9c3a](https://github.com/teamrig/teamrig/commit/04b9c3a5e28ea10d9147d62e9217eff956dfaa76))
* **host:** a permissions port: allow and deny rules, the credential deny lines and the trusted routes (T4750) ([8dc641b](https://github.com/teamrig/teamrig/commit/8dc641b7619538b7a2055f075285385b30f01245)), closes [#1988](https://github.com/teamrig/teamrig/issues/1988)
* **interface:** the served interface is 1.4, the minor that adds the stats document ([#2058](https://github.com/teamrig/teamrig/issues/2058)) ([e578287](https://github.com/teamrig/teamrig/commit/e578287f9144764565c1a37a4b93ff103c20cdc9))
* **interface:** the stats body serves the register's numbers over a range, the tasks behind each count by id ([#2058](https://github.com/teamrig/teamrig/issues/2058)) ([ca0739f](https://github.com/teamrig/teamrig/commit/ca0739f55c7e5ac3f25410918e568ab74143f8b7))
* **ports:** the host's paths tell its context files (T4749) ([33c40a7](https://github.com/teamrig/teamrig/commit/33c40a728c0a6cb9234de2209ea3b2c3b1296363))
* **queue:** record the tree a step runs on, and start a detached run's log with it ([#708](https://github.com/teamrig/teamrig/issues/708)) ([8c9b108](https://github.com/teamrig/teamrig/commit/8c9b108e776f262cd3d1a8d0cd0d188e14c3402d))
* **read:** teamrig read stats serves the register's numbers over --range, with validUntil for the counts the clock ages ([#2058](https://github.com/teamrig/teamrig/issues/2058)) ([1cd81ac](https://github.com/teamrig/teamrig/commit/1cd81ac3e4887d1f02f6646b7d7d27ed79a288c7))
* **register:** the end of a calendar day in the team's zone is exported for the stats document ([#2058](https://github.com/teamrig/teamrig/issues/2058)) ([ece7123](https://github.com/teamrig/teamrig/commit/ece7123a39e7117a5d4c708eac2a9dabe75caf99))
* **test:** a teamrig test log starts with the folder and tree it ran on ([#708](https://github.com/teamrig/teamrig/issues/708)) ([fc3a450](https://github.com/teamrig/teamrig/commit/fc3a450abbf3b8047a8699cdeb5347f6070a0968))


### Bug Fixes

* **cli:** open's help says it takes no --session and names --terminal print ([029c5bd](https://github.com/teamrig/teamrig/commit/029c5bd51ee22c6717c560eb271be76d577f39a3)), closes [#1307](https://github.com/teamrig/teamrig/issues/1307)
* **delivery:** the tree header names a Windows top level with backslashes, like the folder line ([#708](https://github.com/teamrig/teamrig/issues/708)) ([d169e83](https://github.com/teamrig/teamrig/commit/d169e8368952d10e762e4672ac37e0b894ea5704))
* **rename:** point another session's rename at inbox status, never a read ([#1255](https://github.com/teamrig/teamrig/issues/1255)) ([e76b04a](https://github.com/teamrig/teamrig/commit/e76b04a4b2b8791968014cdd5855f49aac3d07d9))
* **rename:** print the follow-up steps for the renamed session ([#1255](https://github.com/teamrig/teamrig/issues/1255)) ([77da92c](https://github.com/teamrig/teamrig/commit/77da92c840951d1a80516a36f4e38166766f7e33))

## [0.498.0](https://github.com/teamrig/teamrig/compare/teamrig-v0.497.0...teamrig-v0.498.0) (2026-11-21)


### Features

* **adapters:** the Claude Code adapter fills the hook bridge and the tool-call shape (T4749) ([ebc5609](https://github.com/teamrig/teamrig/commit/ebc5609963e6e257ed0890f756de8c2c751be5ed))
* **cli:** a hook command reads its input and words its reply through the host's bridge (T4749) ([18294ff](https://github.com/teamrig/teamrig/commit/18294fff1ad374cc0962af35557c21c76119f413))
* **cli:** a run asks its host for its paths and its own folder (T4749) ([16f7b0c](https://github.com/teamrig/teamrig/commit/16f7b0c15885690f52122d0912e8c0c2e726cbad))
* **cli:** teamrig ui starts the dedicated UI in the terminal it is run in (T4761) ([3302d9e](https://github.com/teamrig/teamrig/commit/3302d9edeb4f81dfdf2b06bae5f4ae15682c5108))
* **composition:** the host source refuses an adapter that leaves a port unnamed (T4749) ([a60943e](https://github.com/teamrig/teamrig/commit/a60943ebf25f92746fa178e79928a13c3cc406b5))
* **config:** namedOnly gives a setting's value less every key its schema does not name (T4741) ([bf71003](https://github.com/teamrig/teamrig/commit/bf7100312363f35d85058be51660fd2ace209b94))
* **config:** the schema marks how teamrig read serves a key that may name a secret (T4741) ([d235839](https://github.com/teamrig/teamrig/commit/d2358393d39d20369b0a639257c210001eed6113))
* **config:** ui.path names a UI entry script to start in place of the released UI (T4761) ([2c1872f](https://github.com/teamrig/teamrig/commit/2c1872f34a970c0bc27836ac69a4e124b782c097))
* **hooks:** refusal and heldBack give a guard's answer as a reply (T4749) ([b83d88b](https://github.com/teamrig/teamrig/commit/b83d88b23ae15725b6d26c093e716a41e4da5351))
* **host:** a hook event says why its session ended (T4749) ([472c96d](https://github.com/teamrig/teamrig/commit/472c96d8d6fcdb50670a3111b18bae286e963089))
* **host:** a tool call that stops the turn to ask says what it asks, and its first question (T4749) ([2d54db4](https://github.com/teamrig/teamrig/commit/2d54db448a9438cfb5cff698c8acdac810cea5ce))
* **host:** the hook event names the session's title and the turn's effort (T4749) ([657af2a](https://github.com/teamrig/teamrig/commit/657af2a914d160ae6160ba94cfae4e5a612db688))
* **interface:** a document's revision as one text of what decides its answer (T4741) ([79da9d3](https://github.com/teamrig/teamrig/commit/79da9d3658ef86f486d072bd3400a39b1c7f1f84))
* **interface:** a task's ref and source as data, through a connector port GitHub is the first to fill (T4741) ([280a9c3](https://github.com/teamrig/teamrig/commit/280a9c393b1e13e8502342c4c4cb1820d5e5c8dd))
* **interface:** goalsBody, the goals a team's tasks may serve as data (T4829) ([f02dde9](https://github.com/teamrig/teamrig/commit/f02dde9f7b6e0ecb4e53d021e82797626034d00c))
* **interface:** historyBody serves one task's events, each text marked and cut ([#2058](https://github.com/teamrig/teamrig/issues/2058)) ([d92c378](https://github.com/teamrig/teamrig/commit/d92c378bfc475b6d9b7b0043cb883f3d77b78561))
* **interface:** sessions serves a team's own words only to itself and the teams below it (T4741) ([ea191ad](https://github.com/teamrig/teamrig/commit/ea191addf4fec0be44bdbb9a10bd72ccf7b2c8ad))
* **interface:** the config document, every setting row with its value scanned text by text (T4741) ([a7fc489](https://github.com/teamrig/teamrig/commit/a7fc48923a040e612ba126681bdddd0ac1191968))
* **interface:** the plan document's builder, a team's active tasks as its plan places them (T4829) ([14d3d10](https://github.com/teamrig/teamrig/commit/14d3d10153f98057c7c0f05623381ed3edc56b56))
* **interface:** the plan names who else needs each task and each finished task's work class (T4829) ([fabe9cc](https://github.com/teamrig/teamrig/commit/fabe9cc673b0847bf3a7ff10e4aefb3fcdd2c6fe))
* **interface:** the public interface's version, envelope and text rules (T4741) ([5c8246d](https://github.com/teamrig/teamrig/commit/5c8246d2b6f662d615f70bdc294aadde73b05859))
* **interface:** the served interface is 1.1, the minor that adds the plan document (T4829) ([9e9cfc8](https://github.com/teamrig/teamrig/commit/9e9cfc81142e762769bd267f70fb0548e90c9960))
* **interface:** the served interface is 1.2, the minor that adds the goals document ([#2058](https://github.com/teamrig/teamrig/issues/2058)) ([f3c2d97](https://github.com/teamrig/teamrig/commit/f3c2d971fa9fc1e352407e8bdb24e8c36012ef02))
* **interface:** the served interface is 1.3, the minor that adds the history document ([#2058](https://github.com/teamrig/teamrig/issues/2058)) ([fc36b9f](https://github.com/teamrig/teamrig/commit/fc36b9f99d27ca332885410f9fe836fff7bc8f0f))
* **interface:** the sessions document, every session of the tree with its place, hire, state and unread count (T4741) ([6749391](https://github.com/teamrig/teamrig/commit/674939194dbb2d29a12396de4896c0e9f2f6b2d8))
* **interface:** the tasks document, each served field named one by one (T4741) ([18f74c0](https://github.com/teamrig/teamrig/commit/18f74c0fa4f17dd5dfc84abd515e1dc8e0b292b8))
* **ports:** the host ports HookBridge and ToolCallShape, named by every host adapter (T4749) ([06f53eb](https://github.com/teamrig/teamrig/commit/06f53eb1b40170b5ba4a66757bd20cd1addfa061))
* **ports:** the host's paths port, its own folder and its temporary one (T4749) ([af012ac](https://github.com/teamrig/teamrig/commit/af012ac49db5c972a6c91249988d431162dfe6ca))
* **ports:** the host's paths tell its memory folders, scratchpads, plan files and shell snapshots (T4749) ([977a89f](https://github.com/teamrig/teamrig/commit/977a89f924d02222a7b3be58ecd71ab914291336))
* **ports:** the host's paths tell its settings files and its worktrees (T4749) ([144c267](https://github.com/teamrig/teamrig/commit/144c2675f575f5c69722a7ceaf54270ee7b808aa))
* **ports:** the host's paths tell the folder it loads a person's skills from (T4749) ([c360029](https://github.com/teamrig/teamrig/commit/c360029840ea89c3e4d2ef0b1a3d1ad7c3030acd))
* **read:** read --unless answers a document the reader holds as unchanged, with no fold (T4741) ([4124962](https://github.com/teamrig/teamrig/commit/412496260f017b6d5d21522b1d452b1d0dcf588c))
* **read:** read serves the config document, and answers it to a run with no team (T4741) ([a1e1cda](https://github.com/teamrig/teamrig/commit/a1e1cdaf1e49dafd59ffa9e93edbab5bf4f31555))
* **read:** read serves the meetings document (T4741) ([907c1be](https://github.com/teamrig/teamrig/commit/907c1beed7a1a97ee072a7bfbbc1edef2035cbc2))
* **read:** teamrig read, the public interface's read side, serving tasks (T4741) ([281cf29](https://github.com/teamrig/teamrig/commit/281cf2903fb23d86512f3d3cb1b6542d00feef5a))
* **read:** the goals document, a team's goals and those of the teams above it (T4829) ([e62d39a](https://github.com/teamrig/teamrig/commit/e62d39a6b3a7c335f8f7aace80c8d7ee3076d38a))
* **read:** the history document serves one task's events, named with --task ([#2058](https://github.com/teamrig/teamrig/issues/2058)) ([a8c97a2](https://github.com/teamrig/teamrig/commit/a8c97a2db577ce50ec7f6c831b66d923ba8a2fcf))
* **read:** the inbox document, a session's own lines with none marked read (T4741) ([486c5dc](https://github.com/teamrig/teamrig/commit/486c5dc2181e9d43d11844103f314d1105701872))
* **read:** the plan document, a team's tasks as teamrig's own tree places them (T4829) ([fc7f239](https://github.com/teamrig/teamrig/commit/fc7f2397704c6c38074c4c14c30e3bc2198d82ce))
* **read:** the sessions document and --conversation, the caller's own session by its conversation (T4741) ([1755854](https://github.com/teamrig/teamrig/commit/1755854721d270cbb3979311e5bf4ab74e03d303))
* **secrets:** a Discord webhook URL is a secret shape (T4741) ([330b68d](https://github.com/teamrig/teamrig/commit/330b68d294b530a87886bcf36bdda2bd8a9bee55))
* **secrets:** an npm token and a Slack webhook URL are secret shapes (T4741) ([1c53325](https://github.com/teamrig/teamrig/commit/1c53325b1ad994507d982295964618ab5c628806))
* **ship:** a merge's pull request takes its task's issue title, Closes line and labels, and opens none for a task with no issue (T4796) ([804cee6](https://github.com/teamrig/teamrig/commit/804cee6ce815767c4bba46c40c74a8e71e48f7c0))
* **ship:** dress a ship's pull request from its task: issue title, Closes line, the repo's labels (T4796) ([258feda](https://github.com/teamrig/teamrig/commit/258feda3e11b29aec835404fcf5e554ecd23adaa))
* **ship:** ship.ts pr titles, closes and labels the pull request from its task, and opens none for a task with no issue (T4796) ([137605f](https://github.com/teamrig/teamrig/commit/137605f7fadec8d9dbb242c334a9ed6923f8f585))
* **ui:** a pinned UI release is fetched once, held to its sha256 and found installed after (T4761) ([0fd1114](https://github.com/teamrig/teamrig/commit/0fd1114becdf4710040f9ca8a693772adf57dfa2))
* **ui:** a read UI archive is written under the kit home and counts as installed by its mark (T4761) ([f23fd22](https://github.com/teamrig/teamrig/commit/f23fd222688ee80a3dc590180b7a2cdec5e1f2c5))
* **ui:** a released UI gets only the caller's paths, terminal, locale and teamrig variables (T4761) ([2c0de03](https://github.com/teamrig/teamrig/commit/2c0de03873fb10b6c9eeead7b85a3485712f6340))
* **ui:** teamrig ui starts the pinned released UI when ui.path is unset (T4761) ([fb06537](https://github.com/teamrig/teamrig/commit/fb0653742cd74c63536588301670d7ec4855a0d1))
* **ui:** the fetch of the dedicated UI's archive follows a few https redirects itself (T4761) ([1a8ac62](https://github.com/teamrig/teamrig/commit/1a8ac626f255703c4e78ce640b8ec4cecc7b35a5))
* **ui:** the reader of the dedicated UI's archive holds its bytes to a pinned sha256 (T4761) ([943bfb0](https://github.com/teamrig/teamrig/commit/943bfb01b09e9b5f847c34656cab5125fda91cc7))
* **ui:** the released UI's pin is a constant of teamrig's source, never a config key (T4761) ([3208f11](https://github.com/teamrig/teamrig/commit/3208f11470d944f962bf04d8bbf62744eb5539a6)), closes [#1980](https://github.com/teamrig/teamrig/issues/1980)


### Bug Fixes

* **cli:** teamrig ui is a write, so /teamrig runs it only when the person types it (T4761) ([b34a7f7](https://github.com/teamrig/teamrig/commit/b34a7f7396754ddfd2098f9d9ab7f23774f2047b))
* **config:** ui is an owner-gated key, as teamrig ui runs the script ui.path names (T4761) ([ddd3b93](https://github.com/teamrig/teamrig/commit/ddd3b9313348169223a84a0c023e93050af30b55))
* **github:** a closed issue's evidence is the page teamrig builds, never the address the API sent ([#1982](https://github.com/teamrig/teamrig/issues/1982)) ([9aee640](https://github.com/teamrig/teamrig/commit/9aee6402a478df5de9bb5eee8075cb7d998cf5d6))
* **goals:** a goal record's time is held to the stamp teamrig writes ([#2058](https://github.com/teamrig/teamrig/issues/2058)) ([4daa238](https://github.com/teamrig/teamrig/commit/4daa2389e6dce5a9f81af13e84355743455c3312))
* **interface:** a cut inbox line is keyed by its place in the file, not by a fingerprint of its words (T4741) ([bae4cfc](https://github.com/teamrig/teamrig/commit/bae4cfc80d8c41d52079d36c3cc0e93d6ac4cb2e))
* **interface:** a read's problems name a file from its team's folder down and never quote a parser (T4741) ([77146c8](https://github.com/teamrig/teamrig/commit/77146c819daac3440754ea6b25b8799d80e73202))
* **interface:** a ref's url is served only as an https address (T4741) ([39c8312](https://github.com/teamrig/teamrig/commit/39c831235fe6293a80237880e4708fff9ac2f554))
* **interface:** a task's source name and the inbox's session name pass the secret scan (T4741) ([fda4ea7](https://github.com/teamrig/teamrig/commit/fda4ea7915a083051fb842b6eb1fce7e926a93ac))
* **interface:** read holds --team and --owner to an id's shape and serves inbox only to a session the team has (T4741) ([6089986](https://github.com/teamrig/teamrig/commit/608998681d9c86aa64114105ce1977d85a700fa1))
* **read:** a goal slip's time is served as the instant it reads as ([#2058](https://github.com/teamrig/teamrig/issues/2058)) ([a464a38](https://github.com/teamrig/teamrig/commit/a464a38d992c99db12f364a8965704649ed76141))
* **read:** a team whose config names no lead serves no leader, never an empty id ([#1982](https://github.com/teamrig/teamrig/issues/1982)) ([820c442](https://github.com/teamrig/teamrig/commit/820c442646d74f10505b0308399c3601d2237282))
* **read:** a week's rate that cannot be read fails the plan's revision as it fails the plan (T4829) ([c6efb71](https://github.com/teamrig/teamrig/commit/c6efb7194ae7d61210eed1bb915a64de9fb41c6b))
* **read:** the plan serves a wait's stored time that reads as none as null ([#2058](https://github.com/teamrig/teamrig/issues/2058)) ([5e975c4](https://github.com/teamrig/teamrig/commit/5e975c42bd9266c822bb74b34dccdea627718572))
* **register:** an event's time is held to the stamp the register writes ([#2058](https://github.com/teamrig/teamrig/issues/2058)) ([5afe6fa](https://github.com/teamrig/teamrig/commit/5afe6fa044c554eb5b6106e3dea778b2f29c4e4a))
* **ship:** a note that is Part of or Refs the task's issue gets no Closes line, so a slice's merge leaves it open (T4796) ([c6e4f24](https://github.com/teamrig/teamrig/commit/c6e4f2401e34e142bf3bb7b07729fc7f5014a84f))
* **ui:** a released UI gets only the TEAMRIG_ variables the CLI reads, not every TEAMRIG_ name (T4851) ([1ddece1](https://github.com/teamrig/teamrig/commit/1ddece10da49e0a917213edf4cbefec65399585c))
* **ui:** a released UI installs whole into a folder of its pin, and each start holds every file to it (T4761) ([81a9952](https://github.com/teamrig/teamrig/commit/81a9952eeb623a10364e4fa705942b210f9789c0)), closes [#1980](https://github.com/teamrig/teamrig/issues/1980)

## [0.497.0](https://github.com/teamrig/teamrig/compare/teamrig-v0.496.0...teamrig-v0.497.0) (2026-11-21)


### Features

* **adapters:** Claude Code, GitHub and local say what they support (T4618) ([457cc14](https://github.com/teamrig/teamrig/commit/457cc14fd310fa16a7f0bd6757913010ce36cfb0))
* **adapters:** the six built-in terminals declare what each can do ([#1984](https://github.com/teamrig/teamrig/issues/1984)) ([98780bc](https://github.com/teamrig/teamrig/commit/98780bc3840f6c2988b7e8e13c42ebb2d6f8e37b))
* **ci:** a boundary check counts what crosses the layers of src, in warn mode (T4618) ([445c3bb](https://github.com/teamrig/teamrig/commit/445c3bbd044b28de11ca34ff5ab61acb28646070))
* **cli:** issue reply refuses an issue two active tasks share, naming them (T3169) ([8f948a8](https://github.com/teamrig/teamrig/commit/8f948a86136dba81149d0bde6c5e16d1bd73d5cd))
* **cli:** issue reply takes the thread's state with its words, replacing issue comment (T3169) ([32f01f6](https://github.com/teamrig/teamrig/commit/32f01f665ee62fdc9b892de0e0f6d9fc484894fe))
* **composition:** the loader reads the six terminal adapters, and the parity page draws them ([#1984](https://github.com/teamrig/teamrig/issues/1984)) ([47b9804](https://github.com/teamrig/teamrig/commit/47b98044705ec1a11a7ddc103b4101e315025c2a))
* **composition:** the loader takes an adapter by its id, and toggles resolve on its manifest (T4618) ([e2ec3db](https://github.com/teamrig/teamrig/commit/e2ec3dbe7074daa4d2dd7e481ab4b84b3e7de8ad))
* **config:** version 9 takes issue comment off each service role, a role left with none dropped (T3169) ([08859bd](https://github.com/teamrig/teamrig/commit/08859bd375dc56ce8980198f5f3941c3f5f02434))
* **conformance:** a port's contract is a value an adapter binds, and its cases run to results ([#1984](https://github.com/teamrig/teamrig/issues/1984)) ([dbbce9f](https://github.com/teamrig/teamrig/commit/dbbce9f6825f40c3d9c19e06275bb1250e24c2e5))
* **conformance:** an adapter's manifest picks the cases that run for it ([#1984](https://github.com/teamrig/teamrig/issues/1984)) ([878b3b4](https://github.com/teamrig/teamrig/commit/878b3b47e5e7c5c59d49f973beadf190cb528b39))
* **conformance:** the kit lists its contracts and fails one a liar passes ([#1984](https://github.com/teamrig/teamrig/issues/1984)) ([e8d3608](https://github.com/teamrig/teamrig/commit/e8d3608e6dd3c6a51703848aed76a011edf2390b))
* **conformance:** the terminal contract, with a reference terminal and two liars ([#1984](https://github.com/teamrig/teamrig/issues/1984)) ([e3e8230](https://github.com/teamrig/teamrig/commit/e3e8230c89528be67885876f238c997bd33fa09c))
* **connectors:** the GitHub adapter builds its tracker and code host ([#1885](https://github.com/teamrig/teamrig/issues/1885)) ([ec072f5](https://github.com/teamrig/teamrig/commit/ec072f5acf24989a27ebfab2920292807d11bf7c))
* **core:** a program run takes the environment its caller sets ([#1885](https://github.com/teamrig/teamrig/issues/1885)) ([b9551e6](https://github.com/teamrig/teamrig/commit/b9551e64325f76bccb19b66d8c33cd5628a61bc8))
* **core:** a reader for the stored host session field, under its new name or a store's old one (T4762) ([e751f16](https://github.com/teamrig/teamrig/commit/e751f16a3a14edd92ce1f3a151735a9eaf93b751))
* **core:** an HTTP client port for connectors: https only, no redirect followed, a time and a length limit (T4754) ([207e28e](https://github.com/teamrig/teamrig/commit/207e28e5299caea86cff836d80196134fe84b763))
* **core:** the stamp's name, link and version as parts, for a tool whose text is not Markdown (T4754) ([fdaf955](https://github.com/teamrig/teamrig/commit/fdaf95529efcce6ba9bb10c0ec3be94bce821617))
* **docs:** a parity page drawn from what each adapter declares, held by the checks (T4618) ([3f318a3](https://github.com/teamrig/teamrig/commit/3f318a3720ea79358d98d6f4b9a7735084eb8b57))
* **features:** a third feature side, terminal, with a row per request of the terminal protocol ([#1984](https://github.com/teamrig/teamrig/issues/1984)) ([5e8d007](https://github.com/teamrig/teamrig/commit/5e8d0071d1a5136f2dd6871c092a825e0aee7ab6))
* **features:** rows for pools, windows, tuning, refresh, wake cost, tab memory, start size and error kinds (T4743) ([c804285](https://github.com/teamrig/teamrig/commit/c8042854cf0b94e36f28838c7dd3c446ef8d8266)), closes [#1884](https://github.com/teamrig/teamrig/issues/1884)
* **features:** rows typed by their side, and the two kinds of connector as a list (T4618) ([1efac46](https://github.com/teamrig/teamrig/commit/1efac46b975efc6dfbf12fa7f8ccb2abe85d7290))
* **features:** the feature registry names every host and connector feature (T4618) ([3f78435](https://github.com/teamrig/teamrig/commit/3f7843562e75499efbedba17a842c63f0cf30126))
* **github:** a gh runner and a program runner read as each other ([#1885](https://github.com/teamrig/teamrig/issues/1885)) ([f64f3b2](https://github.com/teamrig/teamrig/commit/f64f3b2962c6f86a569bc6c8260cf9d79e61d23f))
* **hooks:** a model notice file reads in the next format, naming the tab hostSession (T4762) ([b7d8c0c](https://github.com/teamrig/teamrig/commit/b7d8c0c1e981060e92fc5b282e0ed61bb56fd043))
* **hooks:** name the teamrig command for each raw gh write (T4819) ([41a7214](https://github.com/teamrig/teamrig/commit/41a72149a5aa1bda6a911560b8a937f6143a216f))
* **hooks:** read a raw gh call as a read or a write, and where a write lands (T4819) ([bedcfd1](https://github.com/teamrig/teamrig/commit/bedcfd1bda2fee96193e4bce71dab5ebaa9efcf9))
* **hooks:** the cold-send log counts a hold whose line names the tab hostSession (T4762) ([40d16fc](https://github.com/teamrig/teamrig/commit/40d16fc592b62edd633aca0f63db32b7993aefbf))
* **hooks:** the exec guard refuses a raw gh write on the team's GitHub repositories (T4819) ([0e9084b](https://github.com/teamrig/teamrig/commit/0e9084b80eac1ca445055b3964ffd196217efe68))
* **hooks:** the hint log counts a hint whose line names the tab hostSession (T4762) ([57d2d4d](https://github.com/teamrig/teamrig/commit/57d2d4d17bfdfbc08c4152806fca4229d17f6636))
* **host:** the usage meter reads the plan's week and five-hour windows (T4750) ([5fcad22](https://github.com/teamrig/teamrig/commit/5fcad22568c23959ed6cdb41194386e7495ce45e)), closes [#1988](https://github.com/teamrig/teamrig/issues/1988)
* **inbox:** a mark of the next format reads, naming the tab hostSession (T4762) ([a106df4](https://github.com/teamrig/teamrig/commit/a106df400fb1a05030a3594d820425043d595a60))
* **issues:** a tracker names each label as it holds it, so Jira takes the status labels with a space (T4754) ([b09548a](https://github.com/teamrig/teamrig/commit/b09548a1603fe9b83137ac2e7424e2f1265f78a2))
* **issues:** read one issue or pull request as it is now (T3169) ([5a4ecf6](https://github.com/teamrig/teamrig/commit/5a4ecf6776fa8d2694a208d0ece1ad413d788fee))
* **issues:** send a maintainer reply with the state it names, the comment last (T3169) ([ead68ab](https://github.com/teamrig/teamrig/commit/ead68ab14cf50f66714ff3c4a16b2bfa0d8f1291))
* **jira:** a client signs each request in with the site's saved credential, waits out a rate limit and reads the answer to one of three ends (T4754) ([dfdad67](https://github.com/teamrig/teamrig/commit/dfdad67e610ffb00c6d6b21a3f27da970ea1f5d3))
* **jira:** a closed Jira issue's reason reads in the port's words, by what its resolution is named (T4754) ([c38071a](https://github.com/teamrig/teamrig/commit/c38071ab819a229df3c4e36689ae71669ba305f2))
* **jira:** a project is &lt;site&gt;/&lt;key&gt;, with its API root, credential name and issue keys (T4754) ([3824903](https://github.com/teamrig/teamrig/commit/3824903fc13d664b561e43e5e45f725a0147ee90))
* **jira:** assigns an issue to one account and takes it off, by account id (T4754) ([61f0260](https://github.com/teamrig/teamrig/commit/61f0260c103b06392400937701669fd38664ff32))
* **jira:** closes an issue by a transition to a closed status, with the resolution its reason is named by (T4754) ([85a31ee](https://github.com/teamrig/teamrig/commit/85a31eeb017c263fd5c2fb39522f58a95613d80a))
* **jira:** Jira's document format read to plain text and written from it, the credit as its last paragraph (T4754) ([3c3f63e](https://github.com/teamrig/teamrig/commit/3c3f63ed4bccb8e21425633f51ec0155546bfe39))
* **jira:** opens an issue as the project's Task, or its first type that is no sub-task (T4754) ([94ee3b2](https://github.com/teamrig/teamrig/commit/94ee3b246638790e1666d32f850ab438f92830e7))
* **jira:** reads Jira's own id of an issue, so a duplicate's close names an original Jira shows (T4754) ([fef16a8](https://github.com/teamrig/teamrig/commit/fef16a8d29d2c5597486d60e484d7ec893b9c5d1))
* **jira:** reads one issue as it is now, for a reply (T4754) ([7e14b5c](https://github.com/teamrig/teamrig/commit/7e14b5cbd2bc37502442863419005a397e1de525))
* **jira:** the Jira adapter enters the adapter table, its tracker built over the HTTP port and the site's saved credential, and the parity page draws its column (T4754) ([002161e](https://github.com/teamrig/teamrig/commit/002161e88b6cae6ce88499ebc47771c67eed1e18))
* **jira:** the Jira declaration says how far each tracker feature goes today, with no proof claimed (T4754) ([b61cd76](https://github.com/teamrig/teamrig/commit/b61cd76f29f327cfe393289ceee0d52bb6a1e9b1))
* **jira:** the Jira tracker lists a project, watches it, comments, replaces a description and sets labels, and answers a not-built method with its line (T4754) ([f3124d0](https://github.com/teamrig/teamrig/commit/f3124d0acdedbe2151d994015c42b86eea845d72))
* **permissions:** a service role holds no bare comment, as a reply takes the thread's state with its words (T3169) ([51f450b](https://github.com/teamrig/teamrig/commit/51f450b2e66c3682021f7231ed9086491e7bcd5f))
* **plugin-api:** a connector adapter is handed the HTTP client (T4754) ([bca7339](https://github.com/teamrig/teamrig/commit/bca73392d7808ff6359470d422f2fcc72485f9e7))
* **plugin-api:** a terminal adapter's entry, as a host and a connector have theirs ([#1984](https://github.com/teamrig/teamrig/issues/1984)) ([4563709](https://github.com/teamrig/teamrig/commit/4563709ddf40e9dfabe86ede12179f05e0cb3ebe))
* **plugin-api:** a tracker adapter gets the port's result types, the JSON guards, the claim line and the stamp's parts (T4754) ([5f07e28](https://github.com/teamrig/teamrig/commit/5f07e2833733f6cd5796e4a30bb84bf212a29ecf))
* **plugin-api:** the terminal port, request for request the terminal protocol ([#1984](https://github.com/teamrig/teamrig/issues/1984)) ([95fba30](https://github.com/teamrig/teamrig/commit/95fba303696dc8439579f2319d7e58bbafeefdee))
* **plugin-api:** the versioned surface adapters build on (T4618) ([6b2e489](https://github.com/teamrig/teamrig/commit/6b2e48939e6707c7cf1022268473b0b727e29411))
* **refresh:** the restart files read in the next format, naming the tab hostSession (T4762) ([d8162f2](https://github.com/teamrig/teamrig/commit/d8162f2189099a167370a35f45ae568991241b49))
* **register:** a command reads the descriptions of the cards it prints from the history (T4781) ([1b05081](https://github.com/teamrig/teamrig/commit/1b05081a9115c5c427537a769110ae1113811ce5))
* **register:** a snapshot's task lines leave descriptions out (T4781) ([2b1dbfd](https://github.com/teamrig/teamrig/commit/2b1dbfd77dced975282b6b0d7d4e2504a97b8e1f))
* **register:** a task holds the mark of a description its task line left out (T4781) ([869259d](https://github.com/teamrig/teamrig/commit/869259d62e71644d1d8073578922f72aaf0622c6))
* **restore:** a restore entry reads with its session named hostSession (T4762) ([d74c2e5](https://github.com/teamrig/teamrig/commit/d74c2e56b3f7141bc81370f22ac8fafce7024e66))
* **secret-guard:** a pending history clean reads with its session named hostSession (T4762) ([41a42dd](https://github.com/teamrig/teamrig/commit/41a42dd7d6fedbf02bde065f04c3571ccca45707))
* **sessions:** a session record reads in the next format, naming the tab hostSession (T4762) ([489d89c](https://github.com/teamrig/teamrig/commit/489d89ce492e2ccb026180ef59f6438e1bc7c3a5))
* **sessions:** the session log reads the next format, naming a close's tab hostSession, and writes beside it (T4762) ([a9905a9](https://github.com/teamrig/teamrig/commit/a9905a90a878dc6060b71cc1d41db89867421957))
* **ship:** list a base's open pull requests with their head repo, and close one with a comment (T4780) ([23a9516](https://github.com/teamrig/teamrig/commit/23a9516f9459e094b7e5a0d3c6f630caf7d75fc7))
* **testing:** describeContracts runs an adapter's contract cases as its spec ([#1984](https://github.com/teamrig/teamrig/issues/1984)) ([8752c42](https://github.com/teamrig/teamrig/commit/8752c42d2924e015f2c56c0ad72b8be2e2ae8587))
* **turn-log:** a turn log line reads in the next version, naming the session hostSession (T4762) ([926fccf](https://github.com/teamrig/teamrig/commit/926fccfff5aaf0739778de19e3d180f61aab9f0d))


### Bug Fixes

* **ci:** the boundary check lets an adapter's spec bind from the conformance kit (T4750) ([10ef10f](https://github.com/teamrig/teamrig/commit/10ef10fec23a06c681cfe7a0621fad83a7cedc98)), closes [#1988](https://github.com/teamrig/teamrig/issues/1988)
* **conformance:** a named window is a terminal row of its own, out of the open case ([#1984](https://github.com/teamrig/teamrig/issues/1984)) ([bb5afac](https://github.com/teamrig/teamrig/commit/bb5afacfe7e8cb38397a153c3a17ec60261d7e35))
* **decisions:** the batch prints a cut card's what and why from the history (T4781) ([38bd420](https://github.com/teamrig/teamrig/commit/38bd42009954874e8b95639f38a5b2c119d6771b))
* **features:** the comment row names issue reply (T4743) ([3c985df](https://github.com/teamrig/teamrig/commit/3c985dff07e5ce734c694e3ff20cb703b0a3dcc3)), closes [#1884](https://github.com/teamrig/teamrig/issues/1884)
* **github:** a sync judges a cut task's description by its mark (T4781) ([ba1ad7a](https://github.com/teamrig/teamrig/commit/ba1ad7a8337423db472a2cd01089fb91eb7a7ec4))
* **github:** the watcher defaults to the holder of issue close, as no role holds a bare comment (T3169) ([afd2197](https://github.com/teamrig/teamrig/commit/afd21971d037beb27423ae4cc8204291630d97a7))
* **hooks:** the gh write guard fails closed on a -R before the command, placeholders, dynamic words and unread remotes (T4819) ([b80242f](https://github.com/teamrig/teamrig/commit/b80242f946f582b019875ec631760723ab2114a1))
* **issue:** issue similar compares a cut issue's body from the history (T4781) ([efec98d](https://github.com/teamrig/teamrig/commit/efec98daac1d7dc849cfca14c69b1a12a43c66c3))
* **issues:** a reply's status push assigns as the repository push does (T3169) ([a121ae2](https://github.com/teamrig/teamrig/commit/a121ae2982eed84e6373605695594905285b39c4))
* **issues:** the one-issue push plan and reply's set carry the fields main added since (T3169) ([3042d11](https://github.com/teamrig/teamrig/commit/3042d11d3dcd1877d56e291d4674edfe1fa3c3be))
* **meeting:** the agenda prints a cut card's what and why from the history (T4781) ([643e0b3](https://github.com/teamrig/teamrig/commit/643e0b30d8b947821b5f5b9f46697f4c86a827b5))
* **meet:** meet --cards prints a cut card's what and why from the history (T4781) ([7e68967](https://github.com/teamrig/teamrig/commit/7e689672d3305278eac6f0248e9dd153753af1eb))
* **open:** the hidden-console spec waits on the program's own output, and says what it read ([719f903](https://github.com/teamrig/teamrig/commit/719f903bc8b3ea4576f6452efb42a81e57dd4f10)), closes [#1977](https://github.com/teamrig/teamrig/issues/1977)
* **prompt-hold:** a page names the tool and the program only, never an argument (T2963) ([4a6087e](https://github.com/teamrig/teamrig/commit/4a6087ecacc13253f97c4052e6b84f184a51da51))
* **register:** the import judges a cut task's description by its mark (T4781) ([2640b84](https://github.com/teamrig/teamrig/commit/2640b8472772b868504c788efff45ab3339c3729))
* **ship:** a merge and ship.ts pr close the pull requests their head replaces (T4780) ([5a15aed](https://github.com/teamrig/teamrig/commit/5a15aed136155aa6659437c0c623519f41357718))
* **ship:** a plugin manifest is a version file by its shape, so teamrig-pane's release reads as teamrig's (T4821) ([07fe809](https://github.com/teamrig/teamrig/commit/07fe809974a11d879be863d94c3df21846289855))
* **ship:** close the older same-stem pull requests whose work a newer head carries (T4780) ([c5a4423](https://github.com/teamrig/teamrig/commit/c5a4423ec00446e9e24cd25b66cf70420403b9aa))
* **ship:** repos.json names teamrig-pane's release pull request, so ship.ts merge --release lands it (T4821) ([874c9bd](https://github.com/teamrig/teamrig/commit/874c9bd2b6eee2a96390ac4ddca11035ed050106))


### Performance Improvements

* **ci:** a short proof also runs the commit rules, and every check when a change touches the gate itself (T4080) ([51fc979](https://github.com/teamrig/teamrig/commit/51fc9798b16e2dfb0a14c5fff06e9acff7bf5440)), closes [#1518](https://github.com/teamrig/teamrig/issues/1518)

## [0.496.0](https://github.com/teamrig/teamrig/compare/teamrig-v0.495.1...teamrig-v0.496.0) (2026-11-20)


### Features

* **ci:** a change-kind tool names a CI run's change code, docs or design (T4617) ([4642445](https://github.com/teamrig/teamrig/commit/46424452cbb9fbd663cec21b2bf4524673d6428e))
* **issues:** count the status push's writes over the rolling hour (T4592) ([b89ec7b](https://github.com/teamrig/teamrig/commit/b89ec7beec5ff4f73456ac1ffe1157bf4d8c8311))
* **issues:** issue label makes a missing label github.areaOwners names (T4053) ([005be3e](https://github.com/teamrig/teamrig/commit/005be3ec3d55c6b7674e9b04519ddcfb3bcfa035))
* **issues:** the automatic push sends what the hour has left, not an even share (T4592) ([eb0d394](https://github.com/teamrig/teamrig/commit/eb0d394a7eb51f91a539bbe17d8f5710c4fdbaaf))
* **register:** a snapshot holds each kept task as one line and only two days of events (T4076) ([54a19ba](https://github.com/teamrig/teamrig/commit/54a19ba9c3cc4f4a7e64e01b3d2af8fc8cce5da9))
* **register:** a task's folded state as one snapshot line, read back exactly (T4076) ([e9d5881](https://github.com/teamrig/teamrig/commit/e9d58811d6ea44674ce0bfad42f49997d95c078c))
* **register:** the issue migrate role's holder links any team task to its issue ([7916b7a](https://github.com/teamrig/teamrig/commit/7916b7a57ddf8a6085051b9b15c2df5a0f377b34))
* **roles:** issue migrate is a service command a role may give ([2184b9a](https://github.com/teamrig/teamrig/commit/2184b9aff5448c8131478e75e89839088251b59b))
* **ship:** a merge on a merge queue repo enqueues the checked head and waits for the queue to land it, with no landing turn (T3386) ([5b90352](https://github.com/teamrig/teamrig/commit/5b90352ee80e9f46e7ef85dfe8a47ae8976a670b))
* **ship:** a merge queue landing enqueues the approved head and waits for GitHub to land or eject it (T3386) ([91df090](https://github.com/teamrig/teamrig/commit/91df0905a73c8e67e4c31e3d300c551f96487640))
* **ship:** a merge stops waiting for a conditional check its run left out once the summary passed (T4617) ([ecb9226](https://github.com/teamrig/teamrig/commit/ecb92267126d546b8b46a9c109055feabe8de064))
* **ship:** release-pull.ts reads whether a release pull request holds only a release (T4645) ([21a0048](https://github.com/teamrig/teamrig/commit/21a0048f88ad7dd6236a9a815cf4b6a8bed0f5d9))
* **ship:** repos.json names a repo's release pull request branch and changelog (T4645) ([da347c5](https://github.com/teamrig/teamrig/commit/da347c549f60584b6c30f7688f439ab504d9a98e))
* **ship:** repos.json says whether main merges through GitHub's merge queue (T3386) ([9a1315c](https://github.com/teamrig/teamrig/commit/9a1315cf8a32be90046caea0ec0f22277eb0d013))
* **ship:** ship.ts merge --release merges the release pull request on its release task's approval (T4645) ([63aeaad](https://github.com/teamrig/teamrig/commit/63aeaaddaa3c7e51dc6f0ee6196e4291bc3da4ed))


### Bug Fixes

* **check:** LOG-SIZE names each file's own remedy, not teamrig compact for every one (T4686) ([112a72e](https://github.com/teamrig/teamrig/commit/112a72ed6407107c608b6fd4280e6c0963798a5c))
* **ci:** change kind runs the base commit's classifier, never the change's own (T4617) ([78f3c1c](https://github.com/teamrig/teamrig/commit/78f3c1c3c55d7100d62eaf899b1096692af179b9))
* **github:** the issue templates link the outside guide under the org repository (T4326) ([c06f850](https://github.com/teamrig/teamrig/commit/c06f850114da5609f7946bab780968305b09523c))
* **github:** the issue templates link the security advisory form of the org repository (T4326) ([570745c](https://github.com/teamrig/teamrig/commit/570745c62a61c0d65b5389935b5c502619a16703))
* **hooks:** resolve . and .. in a path, not across a command's words ([6c7f4cb](https://github.com/teamrig/teamrig/commit/6c7f4cbe0a2259d1c249f0b4569200fb57743b74))
* **leader-digest:** read a snapshot of task lines, and the history for a cursor before its window (T4076) ([f6d5a37](https://github.com/teamrig/teamrig/commit/f6d5a37ea5a30fb6ae927e706d6c265b46c364bf))
* **meeting-end:** read the history for a meeting that started before the snapshot's event window (T4076) ([7cd689d](https://github.com/teamrig/teamrig/commit/7cd689d7d6688d77d0e313a92695eada834e690f))
* **permissions:** a release merge is a ship role call, so the lead-approved release needs no permission prompt (T4672) ([c988e3c](https://github.com/teamrig/teamrig/commit/c988e3cdd1d4846f4214b61b8f62ade35aff3e91))
* **queue:** a ship holds the slot of the repository its words move, or every slot when in doubt ([#1711](https://github.com/teamrig/teamrig/issues/1711)) ([e91c673](https://github.com/teamrig/teamrig/commit/e91c6735a2d7f18b92e2b2ea91d7d1f5a7446dbf))
* **queue:** a ship step of one word, a whole shell line, holds every slot ([#1711](https://github.com/teamrig/teamrig/issues/1711)) ([ddc27f3](https://github.com/teamrig/teamrig/commit/ddc27f3bc7f965da274e946b4e029cefd56baef9))
* **queue:** a ship step whose program is a script of another repository holds every slot ([#1711](https://github.com/teamrig/teamrig/issues/1711)) ([8562fe9](https://github.com/teamrig/teamrig/commit/8562fe9860254307296dd5702bffb6b981742067))
* **queue:** hold the ship slot per repository, not per host ([#1711](https://github.com/teamrig/teamrig/issues/1711)) ([039ed66](https://github.com/teamrig/teamrig/commit/039ed66a0a3c49063708b8f17aa270096d1223d2))
* **register:** the issue migrate holder never lifts a task kept local (T4606) ([f296bac](https://github.com/teamrig/teamrig/commit/f296bac985b3f5b4a75ff8f541f8f0babf2be4cf))
* **roles:** a migrate counts each issue row toward the daily cap (T4606) ([68c7560](https://github.com/teamrig/teamrig/commit/68c7560d95b4f24edfb85c9869aa7161fc168a1a))
* **ship:** a merge-queue landing waits on or reports merged only the approved head (T4681) ([4bb7ec1](https://github.com/teamrig/teamrig/commit/4bb7ec147077246ba18f84eb8dd5a7dfef4a08e5))
* **ship:** count the tab check runCli runs before step-away as ship code ([#1686](https://github.com/teamrig/teamrig/issues/1686)) ([08e7934](https://github.com/teamrig/teamrig/commit/08e79346792e4289521998f11fa07c8e1aa51bd9))
* **ship:** the start check counts only the CLI commands the ship runs ([#1686](https://github.com/teamrig/teamrig/issues/1686)) ([69a212a](https://github.com/teamrig/teamrig/commit/69a212a752cd73a64e3088da678cc1e48582389b))
* **ship:** the teamrig-pane profile waits for its commit subject gate, not the plugin version gate it dropped (T4678) ([5d740ca](https://github.com/teamrig/teamrig/commit/5d740ca4a02aa427438c977318445dae9023ac19))
* **show:** judge a task's need for the history with windowOpensAfter (T4076) ([5e3769e](https://github.com/teamrig/teamrig/commit/5e3769efbb7b6fef4a754aa00d0f62ecf185dd76))
* **show:** read the history for a task created before the snapshot's event window (T4076) ([054dcab](https://github.com/teamrig/teamrig/commit/054dcab9ae50bbab750d59e54228d9459c3150e1))
* **starter-watch:** list the starters once more when a listing failed or left them out ([#908](https://github.com/teamrig/teamrig/issues/908)) ([797000a](https://github.com/teamrig/teamrig/commit/797000a88466e864bcff08533351065f67b0d4be))
* **team-split:** move a task created before the snapshot's event window with all its lines (T4076) ([8f9c9d6](https://github.com/teamrig/teamrig/commit/8f9c9d67b02b208b0e602149b7a81ec71241eaeb))

## [0.495.1](https://github.com/teamrig/teamrig/compare/teamrig-v0.495.0...teamrig-v0.495.1) (2026-11-19)


### Bug Fixes

* **ship:** a waiting ship's tool is checked against the remote's own head at its start ([#1466](https://github.com/teamrig/teamrig/issues/1466)) ([8cd2ce5](https://github.com/teamrig/teamrig/commit/8cd2ce581dcacb0f08b7c07e112212b7ea80f97b))

## [0.495.0](https://github.com/teamrig/teamrig/compare/teamrig-v0.494.0...teamrig-v0.495.0) (2026-11-19)


### Features

* **github:** read the login the token belongs to (T4581) ([f7c8410](https://github.com/teamrig/teamrig/commit/f7c8410e0366ecaedb98cdd01c4d688d5b094fe1))
* **inbox:** a line naming a p0 sent to many sessions wakes only those who act on it (T4431) ([1b99895](https://github.com/teamrig/teamrig/commit/1b998954976c419ca04045c81e62be5c61b0354f))


### Bug Fixes

* **ci:** the pre-push light checks build the dist before the plugin's tests, which load it (T4595) ([6938809](https://github.com/teamrig/teamrig/commit/6938809267b68c9dd62d8c9905a5bc23e16a0615))
* **issues:** the status push assigns the login the sync runs as, never the repo owner, and a refused assign costs no write (T4581) ([1dea906](https://github.com/teamrig/teamrig/commit/1dea906439880449c704ac64440893bec6c4f46e))
* **push-guard:** a program that may set variables unseen cuts only what runs after it ([ab4d090](https://github.com/teamrig/teamrig/commit/ab4d0909b8c64cf60580a3a5d3320350519bb6f3))
* **push-guard:** resolve a redirection target a line's variable names ([b4d6297](https://github.com/teamrig/teamrig/commit/b4d62972902840466ecf9868033eb20af09e8a41))
* **push-guard:** test a heredoc stored through a variable path ahead of an unknown program ([276b225](https://github.com/teamrig/teamrig/commit/276b225bb940aee0f7e2497a5611db79d2edde01))
* **register:** a proof may wait on its owner's own open task ([#1544](https://github.com/teamrig/teamrig/issues/1544)) ([029aadd](https://github.com/teamrig/teamrig/commit/029aaddf6d85e7f16ecf28f6317040faf6c03c12))
* **register:** a proof waits on its owner's open task only once every --after task is finished ([#1544](https://github.com/teamrig/teamrig/issues/1544)) ([3b4e92e](https://github.com/teamrig/teamrig/commit/3b4e92e096d84600ca661b969a718e35253dc378))

## [0.494.0](https://github.com/teamrig/teamrig/compare/teamrig-v0.493.0...teamrig-v0.494.0) (2026-11-19)


### Features

* **cli:** teamrig issue assign gives one item to its takers ([74b4908](https://github.com/teamrig/teamrig/commit/74b4908f98bebfd73b2b49f2cd9849209214ac6b))
* **github:** the host reads whether a login may be assigned to one item, and the labels it carries ([882d113](https://github.com/teamrig/teamrig/commit/882d113cdae52a361757b3cf824551743f94a095))
* **github:** the runner takes the read of whether a login may be assigned to one issue ([e03f0f5](https://github.com/teamrig/teamrig/commit/e03f0f5773b8a1b2f6fe12fd538c807efe28fc88))
* **issues:** an assign gives an item to its takers, refused on a design issue or for one the host would drop ([023e47b](https://github.com/teamrig/teamrig/commit/023e47b05f78b1dbfcdc547db7a724efa98baaed))
* **marketplace:** installs read the release branch's plugin folder (T4355) ([5d06636](https://github.com/teamrig/teamrig/commit/5d0663647ae5f1fef49ca1dd38bb0837a200ddb9))
* **ship:** ship.ts pr opens the pull request of an approved, pushed head with the ship token (T4364) ([5c236b8](https://github.com/teamrig/teamrig/commit/5c236b8bb070af5dc91f3e49facb9bf712b64d81))


### Bug Fixes

* **config:** config get shows every key the config guard refuses as owner-gated ([#1470](https://github.com/teamrig/teamrig/issues/1470)) ([c993030](https://github.com/teamrig/teamrig/commit/c993030d56f2ab8e6bf7aa253123b709d8b3a2cb))
* **queue:** a memory wait line says the floor is kept free for the host, not the step's need ([#1670](https://github.com/teamrig/teamrig/issues/1670)) ([53d32e7](https://github.com/teamrig/teamrig/commit/53d32e7f5704cec4b899013efb5185796065b1ab))
* **queue:** a re-run's label matches its first run, a re-run word set aside ([#1670](https://github.com/teamrig/teamrig/issues/1670)) ([781e4b6](https://github.com/teamrig/teamrig/commit/781e4b68a9a2c307c37be0fc177e28d7e526d0be))
* **queue:** one outlier run no longer pins a step's memory need, and re-runs match by label without commit ids ([#1670](https://github.com/teamrig/teamrig/issues/1670)) ([5f31192](https://github.com/teamrig/teamrig/commit/5f31192684c528e3aac6bf9f11a5e5160123eeb0))
* **ship:** a ship and a catch-up commit the dist only while the tree tracks it (T4355) ([fe47ef7](https://github.com/teamrig/teamrig/commit/fe47ef7eea2c81edf760fb4334405cb6b86641c6))

## [0.493.0](https://github.com/teamrig/teamrig/compare/teamrig-v0.492.0...teamrig-v0.493.0) (2026-11-19)


### Features

* **budget:** budget.resets lists the person's other Claude accounts as kind account, free again a week after each switch (T939) ([1ddec6b](https://github.com/teamrig/teamrig/commit/1ddec6b70a6ef673fc50b71c96da766408fb2144))
* **check:** name a session left ready with no restart coming ([#705](https://github.com/teamrig/teamrig/issues/705)) ([0664f17](https://github.com/teamrig/teamrig/commit/0664f1790844fd0df6a8c312b92529492227264a))
* **check:** UNKNOWN-GOAL flags a task whose goal tag has no record ([#846](https://github.com/teamrig/teamrig/issues/846)) ([bb30ae4](https://github.com/teamrig/teamrig/commit/bb30ae4d3088353104f5c3efdca94a607da0263b))
* **cli:** every command takes --session and --team ([#654](https://github.com/teamrig/teamrig/issues/654)) ([b5ab4f3](https://github.com/teamrig/teamrig/commit/b5ab4f338226f369cb7b763b6a62eb6b4ad11b33))
* **cli:** the status push sets each held issue's fields and type after its labels (T3406) ([3aca51e](https://github.com/teamrig/teamrig/commit/3aca51e0180b06b3eda3f09bc83e3d290be14d26))
* **config:** github.fields names the issue fields, priority options and types the status push sets (T3406) ([5f0753b](https://github.com/teamrig/teamrig/commit/5f0753be18822880668d557052827cb701e3ebb5))
* **config:** the lead may set github.watcher, one of the sessions (T3447) ([415261e](https://github.com/teamrig/teamrig/commit/415261e16c9d943f323fb009d8badc12a1659e35))
* **github:** read each open issue's fields and type, and write them on the owner's token (T3406) ([66bcef0](https://github.com/teamrig/teamrig/commit/66bcef0848edfd7800962fb099fd4952821c19b2))
* **github:** the allowlist takes one issue field value write and one issue type write, word for word (T3406) ([0dbe0e8](https://github.com/teamrig/teamrig/commit/0dbe0e8d1560310f58d53e877c877f04fe6dd726))
* **github:** the response clock groups its reminders per owner and GH-LATE per check ([#1475](https://github.com/teamrig/teamrig/issues/1475)) ([b64829c](https://github.com/teamrig/teamrig/commit/b64829cbd2a4ae41cdae07d1352a50b72a55300e))
* **inbox:** a line naming unfinished right-now work wakes as --wake now (T4414) ([5fcd904](https://github.com/teamrig/teamrig/commit/5fcd904bd6c4c8c168a76da7b8da95381ae0f493))
* **issues:** an optional fields capability on the tracker port, and the one-way field and type plan (T3406) ([12bc0a1](https://github.com/teamrig/teamrig/commit/12bc0a195c45f37145f76090666941c1c0db946c))
* **register:** a task tree names the sessions a task waits on and what of each (T4414) ([3092344](https://github.com/teamrig/teamrig/commit/3092344cac5de7fe8478aca8cc619ab0ebefa408))
* **ship:** a pull request already open without its Reach section merges with a warning line ([d152005](https://github.com/teamrig/teamrig/commit/d15200588ce6d0e53debe5d4a5900db0c7225e5b))
* **ship:** a repo profile lists the sections a pull request note must hold ([d8b230a](https://github.com/teamrig/teamrig/commit/d8b230ae9f75d2b8c2ac7fa146a0be34feb2c397))
* **ship:** merge opens no teamrig pull request without its Reach section (T3058) ([cc31aa5](https://github.com/teamrig/teamrig/commit/cc31aa5f341c9323f781f5d0acd1d3cf904ee22a))


### Bug Fixes

* **check:** RESTART-STALLED skips a ready session whose Claude Code is gone ([#705](https://github.com/teamrig/teamrig/issues/705)) ([a6182e4](https://github.com/teamrig/teamrig/commit/a6182e437a9446ed3af5db1069dc1babef0c3995))
* **ci:** a release run that opens no release pull request passes (T4347) ([6bea29c](https://github.com/teamrig/teamrig/commit/6bea29c811753f838a4ffc5a708c1078cfc07feb))
* **ci:** the pre-push hook runs light checks and leaves the suite to CI (T4344) ([6f8019e](https://github.com/teamrig/teamrig/commit/6f8019e7c82bf89e9d95908c005b1422870352a7))
* **cli:** a command never sees a --session or --team it does not declare ([#654](https://github.com/teamrig/teamrig/issues/654)) ([ed3f9e6](https://github.com/teamrig/teamrig/commit/ed3f9e6f4da1b0a3c48f6f64c57124d7a6630b9f))
* **cli:** undeclared --session/--team stay out of flags as the line is read, and --session is checked on the team the command runs for ([#654](https://github.com/teamrig/teamrig/issues/654)) ([c8000af](https://github.com/teamrig/teamrig/commit/c8000aff8dbf5a11d9347be310be3c31c0013071))
* **github:** a grouped GH-LATE keeps its key when its newest late thread is answered ([#1475](https://github.com/teamrig/teamrig/issues/1475)) ([1939eb0](https://github.com/teamrig/teamrig/commit/1939eb00d5e7381d18918f28f7add414542ec308))
* **idle:** a closed session asked to wake for right-now work keeps its place first in the reopen line (T4414) ([3f78fa2](https://github.com/teamrig/teamrig/commit/3f78fa228d903d1fe0120abf7c9e7e0105ae30db))
* **idle:** a closed session reopens for right-now work of others that waits on it (T4414) ([78d245b](https://github.com/teamrig/teamrig/commit/78d245bbc2b93377db04f8f1b053752615d7cb86))
* **issues:** the status push names a task on an open pull request as one, not as unlisted ([#1451](https://github.com/teamrig/teamrig/issues/1451)) ([de09404](https://github.com/teamrig/teamrig/commit/de09404d783ba3f3f5ee8942a962113834878fa6))
* **meeting:** one spotlight dims the host at a time, so a second meeting lifts the first's (T4294) ([5739de0](https://github.com/teamrig/teamrig/commit/5739de016998f1c9bbdb670afdccbcac620cabe7)), closes [#1674](https://github.com/teamrig/teamrig/issues/1674)
* **push-guard:** read the jobs builtin's -x form as a launcher and an unseen setter (T4423) ([7fd91a2](https://github.com/teamrig/teamrig/commit/7fd91a28c7d689c286942593d2ad299cc1e876c5))
* **queue:** a step's time limit leaves out the time its share was set aside (T4218) ([768212f](https://github.com/teamrig/teamrig/commit/768212f4b7b8dfe8cde7a880dc01fe7cca70b204))
* **register:** a note-only set points to update --note ([#701](https://github.com/teamrig/teamrig/issues/701)) ([4a325fb](https://github.com/teamrig/teamrig/commit/4a325fb1c8fb61edea634819bd6fd4a8d92d65aa))
* **register:** right-now work handed to a closed owner reopens it at once, and its NOTE no longer says it is woken at an idle prompt (T4414) ([124f978](https://github.com/teamrig/teamrig/commit/124f978e5ff0b41bc2d2409fa5bb8e48b049519f))
* **register:** right-now work waiting on a session wakes it, and reopens it when closed (T4414) ([da63252](https://github.com/teamrig/teamrig/commit/da632523ea79505a1eef7e32e5ba2f392e8ddc58))
* **ship:** a merge reads an approved head's work by the version files the ship sets again, the release manifest too (T4298) ([27dbeae](https://github.com/teamrig/teamrig/commit/27dbeae96baca58b1ee06c5ba73ddd4900a44c9b))
* **ship:** a merge's drift check retries a fetch that lost a ref race, and one that cannot read keeps exit 0 ([#1452](https://github.com/teamrig/teamrig/issues/1452)) ([8f8c225](https://github.com/teamrig/teamrig/commit/8f8c225550b1a244b3f8f3c007aa4a2dff149b1a))
* **ship:** an empty plan ships the commits a branch already carries, so an outside pull request keeps its author (T4116) ([eeac703](https://github.com/teamrig/teamrig/commit/eeac703418d8888382e0c529b939c1b10963bb40))
* **ship:** only an older merge whose checks passed holds the landing turn (T4196) ([1192137](https://github.com/teamrig/teamrig/commit/1192137ed8f6c2d33e59d266e0058f46c51d8e15))
* **update:** the update check reads the version a git-subdir marketplace entry installs (T4355) ([5665f10](https://github.com/teamrig/teamrig/commit/5665f104d077965e857f58427b48c466a9bb0162))
* **wake:** a closed session's CLOSED line for right-now work says its reopen goes first (T4414) ([0b710cc](https://github.com/teamrig/teamrig/commit/0b710cc1008dbb2b535f3cd851f915318b4020fc))
* **worktree:** a branch id with a leading zero names no task (T3269) ([38355ba](https://github.com/teamrig/teamrig/commit/38355ba6d868e74efab5d9f97699b4b9a1e0fd8b))

## [0.492.0](https://github.com/teamrig/teamrig/compare/teamrig-v0.491.0...teamrig-v0.492.0) (2026-11-18)


### Features

* **budget:** budget cut --stop holds a session whatever its use, up to the week's reset (T3455) ([ec4cbee](https://github.com/teamrig/teamrig/commit/ec4cbeeef79b0368700dc08fda45634fd6db9cd4))
* **check:** warn the lead when a team log nears the task pane's read limit (T3482) ([dae2f01](https://github.com/teamrig/teamrig/commit/dae2f01d3fab306abddbbe168f277ab771d4f12a))
* **ci:** a short proof runs the scrub, DCO, typecheck and the changed files' specs, recorded apart from the pass record (T3414) ([d8a4440](https://github.com/teamrig/teamrig/commit/d8a4440b1a05ded6620f0fc3f7b47dadf2024ec1)), closes [#1372](https://github.com/teamrig/teamrig/issues/1372)
* **ci:** the pre-push hook proves a branch with the short checks when repos.json's merge switch is on (T3414) ([d0cdbff](https://github.com/teamrig/teamrig/commit/d0cdbffa7faf546a56d7849cb6ab68e59ca2dce9)), closes [#1372](https://github.com/teamrig/teamrig/issues/1372)
* **cleanup:** teamrig cleanup launchers lists orphaned tab launchers and ends them with --yes (T4108) ([0b22067](https://github.com/teamrig/teamrig/commit/0b22067f98bd55bed10fb88765cf66200a258341))
* **cli:** teamrig follow, follow --list and unfollow, the issues and pull requests a session follows (T3363) ([8ea2fc8](https://github.com/teamrig/teamrig/commit/8ea2fc805c44b05f26e5c383a579e316d5b848c8))
* **cli:** teamrig pipeline front puts a task's steps at the front of the host line (T4082) ([7a39dec](https://github.com/teamrig/teamrig/commit/7a39decfe8926077c2ab79948db6c3deb79800a8))
* **cli:** teamrig set --drop-approval gives up a task's approval for a new ask ([f315c72](https://github.com/teamrig/teamrig/commit/f315c7289531225118ea3cd152c363fbce966369))
* **cli:** teamrig step-away and step-back, run inside a queued step (T3336) ([0080370](https://github.com/teamrig/teamrig/commit/00803701add7710bfe7a0582b311dc6db6ea8b0c))
* **config:** github.activity and github.followMax, for the activity a session hears and the items it follows (T3363) ([99ad448](https://github.com/teamrig/teamrig/commit/99ad448bb277cc247736ef648f7d072a86a9cef7))
* **config:** prompts.hookAsks defaults to refuse, so no prompt holds a session by default (T3356) ([2a9d84c](https://github.com/teamrig/teamrig/commit/2a9d84c41194f4c5d4fa1381dbf803e1c392e2af))
* **delivery:** a fronted task's step goes first in the host line, and a request can be read again (T4082) ([8564148](https://github.com/teamrig/teamrig/commit/85641488cfb1ee9317a99a34925953af165bd982))
* **delivery:** a step waiting for the host lock reads its request again once a minute (T4082) ([598c7f6](https://github.com/teamrig/teamrig/commit/598c7f6d8290bd21b41f893950dbd585463e4a42))
* **delivery:** a store of the tasks the lead put at the front of the host line (T4082) ([a53f4a2](https://github.com/teamrig/teamrig/commit/a53f4a20d5ed5b864c944733fde44132b371c22b))
* **delivery:** a team's line requests read its register and front again at each read (T4082) ([bdf61af](https://github.com/teamrig/teamrig/commit/bdf61afbef0c17434d6a371882460b563d3f74bb))
* **env:** credentialsOf gives the credential variables of an environment (T4093) ([f2d7d91](https://github.com/teamrig/teamrig/commit/f2d7d91d904f7e2c18c186de3147bb740e22da96))
* **files:** the files port tells a file's size without reading it (T3482) ([2b82e78](https://github.com/teamrig/teamrig/commit/2b82e7874c2491abcec420f0e4036ecd53b50566))
* **github:** a pull request that closes a task's issue routes its posts, mentions and news to that task's owner, whatever its branch (T3363) ([5bd42a1](https://github.com/teamrig/teamrig/commit/5bd42a169e2c65475f03b20a64a9d9d93a3ed430))
* **github:** issue marks tell a watched issue's close, reopen and labels to its task's owner and its followers (T3363) ([fed0a40](https://github.com/teamrig/teamrig/commit/fed0a40c983130ad97889d83fb5d3695b9d722b4))
* **github:** pull request news reaches the owner of a task linking it and its followers, tells checks turning green, and wakes a session for changes requested on its own (T3363) ([a6bf55a](https://github.com/teamrig/teamrig/commit/a6bf55ad85cab72812cea654917345e239d6a033))
* **github:** route each new comment, review comment and review on a task's or a followed item to its sessions, a question waking the owner (T3363) ([ecceb7e](https://github.com/teamrig/teamrig/commit/ecceb7e1965fb65aec4bdcfdc7de2846608187b0))
* **github:** the auto sync tells a task's owner and its followers a watched issue's close, reopen and labels, in sync state format 6 (T3363) ([fee4225](https://github.com/teamrig/teamrig/commit/fee4225d2fae0dbf9f949f36e3ca5b21ff2f38d9))
* **github:** the automatic sync tells a task's owner and an item's followers each new comment, review comment and review, from the posts its mention scan reads (T3363) ([6b5646f](https://github.com/teamrig/teamrig/commit/6b5646f522f8088e27d7614866d611179af079d4))
* **github:** the follows store, the issues and pull requests each session follows (T3363) ([ab9ce39](https://github.com/teamrig/teamrig/commit/ab9ce3928454db3779cf7218e625104fcfc058f3))
* **git:** the merge git port reads many files at a commit in one git run (T4035) ([506a263](https://github.com/teamrig/teamrig/commit/506a263f033949a1e47d0e2dd18879e26fbcc374))
* **host-lock:** a queued step can set its host share aside and take it back in turn (T3336) ([1653ca4](https://github.com/teamrig/teamrig/commit/1653ca426e7b532635a52b0fa03f8adc9b937009))
* **idle:** a closed session reopens for a pile of inbox lines it has not seen, unless it rests; a closed child lead reopens on every trigger (T3387) ([d50eab2](https://github.com/teamrig/teamrig/commit/d50eab2ea3d4b6bff9bbcfab9d204021cddeccf6))
* **idle:** a tab's idle pass also runs the stale passes of its tree's other teams (T3387) ([c55c098](https://github.com/teamrig/teamrig/commit/c55c098177a0c84578cf024e5f9868a6aed9cc04))
* **merge:** read the checkout a file is in, naming a read git did not answer (T3368) ([0cddf61](https://github.com/teamrig/teamrig/commit/0cddf61b135aadc4ce6c2210e185a2eaa60820de))
* **open:** a launcher census reads every teamrig launch process and which lost their tab (T4108) ([6f2fc3b](https://github.com/teamrig/teamrig/commit/6f2fc3b8f5a07a76803bdaeec1e9127e1d456119))
* **processes:** SessionProcesses lists every process from one listing, and lineage reads it (T4108) ([3ea778c](https://github.com/teamrig/teamrig/commit/3ea778cc0ec7a044130a95f01b3d53e47f743b9c))
* **queue:** a parked step record a dispatcher claims once (T4093) ([61cdad4](https://github.com/teamrig/teamrig/commit/61cdad4646d483c20783337f5e45d7df3f3e7063))
* **queue:** a step can append its output to its own log (T4093) ([cb575a4](https://github.com/teamrig/teamrig/commit/cb575a486aa2369d471aa2db1a1b805d1c60c9a0))
* **queue:** queue and merge steps wait in the host line by their team's live requests (T4082) ([c373ecf](https://github.com/teamrig/teamrig/commit/c373ecf5436d1ad93ddcbe0c09838357e93b8cdc))
* **ship:** a merge of a repo whose main requires CI runs only the short checks before the push (T3414) ([e197de6](https://github.com/teamrig/teamrig/commit/e197de6afcb2e0f7621f2ab6035791f212d7ac8a)), closes [#1372](https://github.com/teamrig/teamrig/issues/1372)
* **ship:** repos.json says what a merge checks locally, the whole suite unless its main requires CI (T3414) ([ef0c316](https://github.com/teamrig/teamrig/commit/ef0c3163d8b25c2cac8df26d1c3b3d5ef5cf390b)), closes [#1372](https://github.com/teamrig/teamrig/issues/1372)
* **ship:** the ship gate proves a tree short with the runner's --short, its record kept apart (T3414) ([b4ec47a](https://github.com/teamrig/teamrig/commit/b4ec47a68e330b92ef0130e3f343498e7208ab59)), closes [#1372](https://github.com/teamrig/teamrig/issues/1372)


### Bug Fixes

* **admission:** a step that takes no ship slot passes every ship behind the one waiting on it (T3336) ([db419b8](https://github.com/teamrig/teamrig/commit/db419b80810248800d7899996009214c674f7dc6))
* **ci:** a local plugin-version run judges the raise against the fork point (T4254) ([d067d1f](https://github.com/teamrig/teamrig/commit/d067d1f6d261c5e25fd23020ca00bdf564ce14a4))
* **ci:** the coverage gate reports a run folder it cannot remove and goes on, never failing on it (T4233) ([02de774](https://github.com/teamrig/teamrig/commit/02de774ab2e1804da21c7b8b5eb3570d7a236e8f))
* **cleanup:** --yes ends an orphaned launcher only when its id keeps the same starter and start (T4108) ([c23ebff](https://github.com/teamrig/teamrig/commit/c23ebffaae2dc26750de14c70dd87b6a26af1ad7))
* **closed-wake:** a close the idle pass made a moment ago is no reopen under way ([#1584](https://github.com/teamrig/teamrig/issues/1584)) ([910195f](https://github.com/teamrig/teamrig/commit/910195f1ce991aadb1ff492efa07fcdbdd59d51c))
* **delivery:** the line front's model holds no file access; its store moves to line-front-store.ts (T4082) ([eb8cbfd](https://github.com/teamrig/teamrig/commit/eb8cbfdaa36a9cf1a6a41a28c19ed56e92566b1c))
* **git:** a git run records why git gave no answer, apart from git's own no (T3368) ([e1206c6](https://github.com/teamrig/teamrig/commit/e1206c646376264ab70c0bbc5a5e8ec53baf2bc7))
* **github:** a mention on an item a team task links to reaches that task's owner, not only an imported task's (T3363) ([cb183b4](https://github.com/teamrig/teamrig/commit/cb183b42d84baaa6da50e197cc87f5107242cdf9))
* **github:** an issue teamrig add opens follows github.stamp too ([#1102](https://github.com/teamrig/teamrig/issues/1102)) ([e7deab2](https://github.com/teamrig/teamrig/commit/e7deab2b9bdd6ecc11b122fef1dfef1f8ca6837a))
* **github:** an outside pull request opened is a plain line to the watcher, which defaults to the GitHub answerer (T3412) ([456d029](https://github.com/teamrig/teamrig/commit/456d02915b88746f632ea37926d79e4e7fa8c8f9))
* **github:** the response clock counts only the team's logins as our answer (T3380) ([a5223fc](https://github.com/teamrig/teamrig/commit/a5223fca091743ec0d6fee3970287fac095c4374))
* **hooks:** no teamrig guard ever asks a person; what it would ask about is refused with the route (T3356) ([b84df35](https://github.com/teamrig/teamrig/commit/b84df351809cac76e3a11916e740c8e1aed4e9f0))
* **hooks:** the drop-cd refusal no longer says to put the steps in a script file (T3291) ([ac95eea](https://github.com/teamrig/teamrig/commit/ac95eea93fe193bf39df36ca5aa5b1a1cea4f3d3))
* **host-lock:** a share an older teamrig took is kept, not set aside, as its release would leave it behind (T3409) ([bb707e8](https://github.com/teamrig/teamrig/commit/bb707e838fd063d829b63c73b0efbdfda6f2469c))
* **host-lock:** a share set aside is removed once its step's process is gone (T3409) ([195c86f](https://github.com/teamrig/teamrig/commit/195c86f8b28df604aa31bc61dc8fa4e9477e7dbb))
* **idle:** only the root team's lead is never closed; a leader stays open while a task waits on its answer or a session it leads runs (T3387) ([af20874](https://github.com/teamrig/teamrig/commit/af2087402bbfef337f48c09bdbe5de74506600a7))
* **issues:** a finished task never closes an issue taken outside the team, or a design issue (T3350) ([8e88928](https://github.com/teamrig/teamrig/commit/8e8892876dfe2006c0575933c963dff1fff33c6d))
* **issues:** issue links plans one link per issue pair, never one issue to itself (T3352) ([cf70e60](https://github.com/teamrig/teamrig/commit/cf70e601aa972ce4f996f57df9f2f6e59bac071c))
* **meet:** --terminal names the terminal searched for a running session's tab too ([#1514](https://github.com/teamrig/teamrig/issues/1514)) ([8d3ca0f](https://github.com/teamrig/teamrig/commit/8d3ca0fc951d6d50b80ccf5334eae259b165d99a))
* **open:** launcher census reads the entry script with win32 path rules, so a Windows command line matches on Linux and macOS (T4108) ([019e69d](https://github.com/teamrig/teamrig/commit/019e69d06a203e9828c4e92be76ef18dbd8eb93f))
* **open:** the keeper starts its program hidden too (T3369) ([bc48322](https://github.com/teamrig/teamrig/commit/bc483226e7a7836debbf0697c4851ef60191f588))
* **parked:** hasParked skips the files a dispatcher already found no step (T4093) ([44dbb1f](https://github.com/teamrig/teamrig/commit/44dbb1fa825c398c93b847b067e616c75807ff0a))
* **queue:** a dispatched step runs as its parker's Claude Code session, never the dispatcher's, and holds no messaging token (T4093) ([ad5f49c](https://github.com/teamrig/teamrig/commit/ad5f49cb8ca86d2f89b935c4aae2eef4e41b1366))
* **queue:** a ship tool run without --merge is a test step and takes no ship slot (T3414) ([67ea7ac](https://github.com/teamrig/teamrig/commit/67ea7aca81438e3d77db759912390f41763cdfd8)), closes [#1372](https://github.com/teamrig/teamrig/issues/1372)
* **queue:** a step passes every ship waiting while a ship holds the slot (T4333) ([817e755](https://github.com/teamrig/teamrig/commit/817e755c09822362863ffdaf0a9cb8af7f77c3eb))
* **queue:** a waiting ship is refused only when the code its tool runs changed, not when main moved on (T3419) ([2765ea0](https://github.com/teamrig/teamrig/commit/2765ea0fa53d23955d8872bc18acab798a95cd35)), closes [#1378](https://github.com/teamrig/teamrig/issues/1378)
* **register:** a restated approval wait keeps the approval unless its note names a new head (T3207) ([38971a4](https://github.com/teamrig/teamrig/commit/38971a461eb098fb79e63245fa0b5171d4623c51))
* **register:** a restated approval wait with no head is refused, naming the head that keeps the approval (T3094) ([c0c5da0](https://github.com/teamrig/teamrig/commit/c0c5da0a98d8b4c5418aec20befc8d23464d84d7))
* **register:** a set on an approved task keeps or refuses, never silently drops, its approval ([41e02ad](https://github.com/teamrig/teamrig/commit/41e02ad39845faf436bdbe8962bce8e94d276a56))
* **register:** auto-archive also does a log's first rotation (T3482) ([a3f3107](https://github.com/teamrig/teamrig/commit/a3f3107b8d3a214f06169f3fac6c66ed11a668ff))
* **release:** the release manifest starts from main's version, 0.489.0 (T3346) ([2837db1](https://github.com/teamrig/teamrig/commit/2837db19bdecbc9c050ceaa1b888e2d929d9f4fd))
* **setup:** the team pointer's git check runs through the kit's git runner (T4035) ([44ea00c](https://github.com/teamrig/teamrig/commit/44ea00cffdeb33b51ba24faf96685e8b584fdd58))
* **ship:** a catch-up sets the release manifest to main's plugin version again (T4298) ([fd7b89b](https://github.com/teamrig/teamrig/commit/fd7b89b79297d0b419f08ab58ad7f3ac9aa444bd))
* **ship:** a merge on the ci gate sets its host share aside for the checks' wait and the merge call (T3336) ([5d31161](https://github.com/teamrig/teamrig/commit/5d3116172a4593549594b8906ed66a368b1c7859))
* **ship:** a merge's catch-up push that loses the version race to a merge landing during its gate catches up again (T4131) ([cae099f](https://github.com/teamrig/teamrig/commit/cae099f3bed69a5e85ae005d13b354f2680e2f94))
* **ship:** a raise that stamps a migration's firstRelease is the raise, taken back for review (T4171) ([0a02199](https://github.com/teamrig/teamrig/commit/0a021998673ee89913100550b72e9fba078fe4a6))
* **ship:** a run without --merge leaves the version raise and the dist out of the head it is approved on (T3346) ([a1db437](https://github.com/teamrig/teamrig/commit/a1db43716899cb0cf6dff8ee0873792d91869cec))
* **ship:** a ship tool check git did not answer is read again, never refused as a changed tool (T3368) ([367e972](https://github.com/teamrig/teamrig/commit/367e9729cd3390d193533ef8b9745724bfc2c57e))
* **ship:** a waiting ship runs from a moved checkout only when it moved forward from its pin (T3419) ([9cfdff2](https://github.com/teamrig/teamrig/commit/9cfdff2cb13d2b54a01bc3643cdbadbe5d585f70))
* **ship:** a waiting ship's code is read from its imports and the roots its tool names, at its pin and its head (T3419) ([19760c5](https://github.com/teamrig/teamrig/commit/19760c53401b52cb2a568ea67189a5d17bc60091))
* **ship:** an approval keeps through a migration's release stamp set again with the raise (T3419) ([12c08aa](https://github.com/teamrig/teamrig/commit/12c08aa8f80fcec67189fe81ac524bfe2dbb22bd)), closes [#1378](https://github.com/teamrig/teamrig/issues/1378)
* **ship:** an approval masks a migration's release stamp only at a version the change ships in (T3419) ([683090e](https://github.com/teamrig/teamrig/commit/683090e1b52aee9a6b9db1fd06f9edf781e71e7f)), closes [#1378](https://github.com/teamrig/teamrig/issues/1378)
* **ship:** an approval's fingerprint drops a diff's closing newline, so a raise sorting last keeps it (T4216) ([9505349](https://github.com/teamrig/teamrig/commit/950534985804bd531b2851263a952d8a0dc4c490))
* **ship:** the ship tool check reads a tool's code one import level per git run (T4035) ([78e5d16](https://github.com/teamrig/teamrig/commit/78e5d16308a648fd57b53812ad52a0240a500591))
* **spawn:** every program teamrig starts is hidden, so a background queue run opens no terminal tab (T3369) ([e03e570](https://github.com/teamrig/teamrig/commit/e03e570d51166600c488ec0fe0deeb0a213572a8))
* **test:** a bare teamrig test runs through the host queue, one spec file small and more heavy (T2323) ([7da07cf](https://github.com/teamrig/teamrig/commit/7da07cf29f07e61d9d29e6676bb424f4534e7deb)), closes [#877](https://github.com/teamrig/teamrig/issues/877)
* **test:** starter-watch specs run Git for Windows' own sh where PATH lacks one, so they no longer skip (T4103) ([7507d6a](https://github.com/teamrig/teamrig/commit/7507d6ac7a7705fd97dd8800dee8babb155f83b5))
* **wake:** a rush poke comes again only after something changed for the session (T3407) ([86b713b](https://github.com/teamrig/teamrig/commit/86b713bf7e27d56dce9248658d287a0e180a20fe))


### Performance Improvements

* **ci:** the coverage suite runs at most 10 test files at once (T4064) ([b829bcf](https://github.com/teamrig/teamrig/commit/b829bcf34ba11b7d99aa016f64ff66b729fe6f80))
* **ci:** the coverage suite runs half the host's cores at once (T4064) ([b11be41](https://github.com/teamrig/teamrig/commit/b11be4155cd337f3f0bff9233edaf626472a0f24))
* **ci:** the local gate runs its checks below normal priority (T4064) ([ab1b088](https://github.com/teamrig/teamrig/commit/ab1b08841f69912c7aa19a2244cdb64d8d97b02d))
* **queue:** a parked step writes only allow-listed variables to disk and runs with the dispatcher's env under them (T4093) ([7b45511](https://github.com/teamrig/teamrig/commit/7b455115e562097b894c7f716f5d57f1af7328a2))
* **queue:** queue --detach parks its step for one dispatcher, so a waiting step holds a file, not a node process (T4093) ([df83852](https://github.com/teamrig/teamrig/commit/df83852e9753604844edeb1abdb2f2112476a4aa))
* **queue:** the detached sweep starts a dispatcher for steps left parked with none running (T4093) ([9be3744](https://github.com/teamrig/teamrig/commit/9be3744bad502825f51ef5ffcb2332e31101a24b))
* **ship:** run the typecheck and the coverage suite once per ship, in the gate (T4064) ([7af92d9](https://github.com/teamrig/teamrig/commit/7af92d93239ef45e5de0fdcc340e034cba3ded01))
