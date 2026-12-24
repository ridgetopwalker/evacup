# Stewardship and root-key handoff

RidgetopWalker LLC is the initial root steward.

- Steward name: `RidgetopWalker LLC`
- Contact: `dev@ridgetopwalker.com`
- Proposed root model: **2-of-3** root keys held by that steward on separate devices

This repository does **not** contain production root private keys. Tests generate throwaway keys. The first production `root/1.json` is created only in an offline ceremony approved by the steward.

## Why 2-of-3 with one steward

One lost or stolen device must not take over the root or lock the project out. Two signatures authorize a directory change or a rotation. The third key is a spare.

Directory, snapshot, and timestamp keys are delegated. Routine catalog refreshes do not need the offline root keys.

## Rotation ceremony

To move from root version `n` to `n+1`:

1. Prepare the successor steward list, threshold, and public keys. Exchange fingerprints over two independent channels.
2. Build `root/<n+1>.json` with the new keys and threshold.
3. Sign it with the current root threshold **and** the new root threshold.
4. Publish the new root, directory, and catalog on the origin and every mirror.
5. Wait while monitors confirm clients accept the new root.
6. Optionally rotate again to retire old keys.
7. Transfer repository, domain, and mirror operations if stewardship itself is moving.

Clients walk the chain one version at a time. A skipped version is rejected.

Root 1 remains the pinned trust anchor after it expires, provided a valid successor chain is published. Clients keep accepting that historical signature and enforce expiry only on the current root. Operators must publish the successor before root 1 expires if they want uninterrupted updates. A client that has already accepted a later root refuses a shorter chain.

## Emergency cases

- **Lost root key below threshold:** use remaining keys and backups. If the threshold cannot be met, recovery requires an app release with a new bundled root. That is the last resort.
- **Compromised root key:** rotate immediately to a root that excludes it.
- **Steward unavailable:** remaining keys that still meet the threshold continue.

## Neutrality

The Trust Directory and mirror tools live in this public repository so they can move with stewardship. Independent mirrors of the directory keep distribution from depending on one host.
