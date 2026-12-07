# Durable portable evidence ledger (development candidate)

Migration 032 adds a minimal database-side state ledger, independent of account
and application foreign-key cascades. It preserves opaque namespace, case and
evidence references and expiry timestamps. Only ready entries retain the
authenticated content digest and byte count. A tombstone clears those fields;
deleting the transient source row or account does not erase the tombstone.

The source trigger rejects reuse of an evidence identity, extending expiry,
changing a sealed digest, or deleting a portable source before it is tombstoned.
Namespace revisions serialize in the database transaction; a single statement
can read an internally consistent revision and inventory. The application
tombstones storage before updating/deleting metadata. The new checkpoint helper
signs that inventory with a separately supplied 256-bit ledger key. It refuses
missing namespaces or inventories beyond its explicit 10,000-object bound.

This is not a claim that a database administrator cannot change the ledger.
Keep authenticated checkpoints and a trusted high-water revision outside
application backups. A database rollback rolls back its ledger. An older
snapshot by itself is not an authoritative current deletion record. Migration
backfill cannot recover IDs already purged before migration; such backups
cannot be treated as complete. The operator still must establish a protected
checkpoint schedule, independent custody, retention and purge rules. This
change does not enable ordinary evidence intake or integrated portable
database/backup restore.

The synthetic HTTP lifecycle runs against local and real S3 storage and adds
negative checks for deleting live metadata, editing a sealed digest, extending
retention, restoring a deleted state, plus expiry, pending upload cleanup,
account deletion, and authenticated checkpoints. No private data is used.
