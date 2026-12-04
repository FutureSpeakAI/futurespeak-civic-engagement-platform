# Contributing

Contributions to original application code are AGPL-3.0-only unless a clearly
identified compatible third-party component retains its original terms.
Contributors retain their copyrights. Preserve existing notices.

1. Open a focused issue or proposal without private installation information.
2. Use fictional generic accounts, places and records. Generate credentials at
   runtime; never commit secrets, `.env`, databases, uploads, screenshots of
   private records, provider capabilities or inherited private history.
3. Follow the workspace structure and explicit migration process. Keep generated
   API contracts consistent with server/client behavior.
4. Test against isolated disposable targets, not your installed service. Include
   negative authorization, private-parent and disabled-effect behavior where relevant.
5. Run the documented frozen install, typecheck/build and affected checks. Preserve
   failures and name unrun/unsupported cases.
6. Update user/operator documentation and dependency notices when behavior changes.

Do not remove authorization, MFA, intake or preview-write guards to make tests
pass. Do not describe fixture callbacks as real provider exchanges. Read
[development](docs/DEVELOPMENT.md) and [release gates](docs/RELEASE-CHECKLIST.md).
