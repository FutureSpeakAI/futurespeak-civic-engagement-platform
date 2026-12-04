# Bound database and restricted-object recovery (experimental)

The offline backup primitive binds an actual exported PostgreSQL transaction
snapshot to an authenticated evidence inventory and independent encrypted object
backup. The database dump is AES-256-GCM encrypted with a separate 256-bit
database backup key. The receipt authenticates snapshot ledger, namespace,
plaintext byte count/digest and encrypted dump digest using the ledger key.
A wrong key, corrupt bundle, mismatched store or stale/conflicting checkpoint
fails before restore writes. Whole-database recovery deliberately refuses
newer evidence revisions rather than resurrecting deleted records. Object-only
recovery retains its separate latest-ledger reconciliation behavior.

The experimental primitive holds at most 64 MiB of dump bytes in memory.
A trusted offline caller supplies the exact pg_dump snapshot callback and
new empty target. Restored evidence is resealed under the new tenant and
namespace, never a raw ciphertext transplant. The isolated CI exercises
actual pg_dump and pg_restore, rebinds the single synthetic source row to the
new namespace in the disposable target DB, checks digest and revokes sessions.
The restored test DB is not launched. Both local and S3 source adapters are
covered by that scenario; the independent backup and destination are local.

No ordinary operator command activates this workflow. Production-scale
streaming, full metadata/ledger rebind including all inactive rows, independent
durable high-water custody, deletion reconciliation for unrelated database
records, key escrow and operational policy acceptance remain release gates.
The fixture is not a production migration script. Do not remove the ordinary
backup/restore hold or enable intake based on this component proof.
