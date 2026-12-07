# Public core and configured installations

The public repository is the neutral core source line. A configured installation
may retain its own deployment wrapper, artwork, policies, private operational
documents, provider setup and database. Those are not public-core fixtures and
must not be imported into this repository.

## Compatibility since v0.1.0

| Area | Public core change | Installation consequence |
|---|---|---|
| Restricted storage | Separate encrypted local/S3 adapters, scoped capabilities and durable evidence ledger | General media does not become evidence storage; explicit separate configuration required |
| Membership review | Assigned independent reviewers and appeals; generic event policy normalization | Preserve existing policy meaning and review history; new policy versions invalidate prior eligibility |
| Database schema | Ordered additive migrations for portable review, ledger and generic policy fields | Back up and validate the actual existing migration ledger; never substitute schema push |
| Recovery | Authenticated database/object binding, streaming archive validation and quarantine | Preserve independent keys and current checkpoints; ordinary backup/restore holds remain |
| Notifications | Dispatch rechecks present identity, consent, eligibility, approval and closure | Queued work is not durable permission to contact someone |
| Distribution | Public allowlist, deterministic manifest/archive, dependency inventory and separate CI scopes | Export corresponding source without installation configuration, identities, databases or secrets |

## Propagating changes

1. Compare the configured installation's source and migration ledger with the
   intended public commit. Similar filenames are not proof of a shared revision.
2. Review source changes and compatibility explicitly. Do not copy an entire
   public tree over a configured application or synchronize databases between them.
3. Back up the installation through its approved process and prove recovery in an
   isolated target before changing an existing schema.
4. Apply reviewed source commits, run explicit migrations, then start matching
   web and worker versions. Preserve the installation's privacy and launch gates.
5. Run that installation's own acceptance checks. Public CI proves its synthetic
   fixture; it does not certify another deployment's identities, records or policy.

Prefer reusable configuration and public interfaces for future shared features.
There is no automatic two-way synchronization, central participant registry or
upstream entitlement check.
