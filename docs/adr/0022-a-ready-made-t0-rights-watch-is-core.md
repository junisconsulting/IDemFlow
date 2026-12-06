# A ready-made T0 Rights Watch is core; custom Permission Watches stay frozen

2026-12-01 · Accepted

A new Global Administrator, or an app granted a T0 Microsoft Graph permission, is the change a
small team most needs to hear about, and Microsoft tells nobody on Entra ID P1. With P2, PIM
mails role assignments only to active administrators, which a tenant run on eligible roles
often cannot reach, and nothing at all is documented for direct members of a role-assignable
group or for application permissions. IDemFlow therefore ships a T0 Rights Watch as a core job:
its rights are not picked by the admin but read from IDemFlow's tier data on every run (every
T0 Entra role and T0 Microsoft Graph application permission), it watches every path except
delegated grants, and the start page shows its new holders. Custom Permission Watches, whose
rights the admin picks, keep working but stay frozen with Permission Check.

Considered options:

- **Leave Permission Watch frozen**: the engine exists, but a small team would first have to
  know which rights are T0 and pick them, the modelling the product promises to spare them.
- **Make all of Permission Watch core**: custom watches are a power-user tool and every new
  right picked is the admin's own model; the T0 case covers what matters for the audience.
- **A pre-filled ordinary Permission Watch**: it would store a fixed list of rights that goes
  stale with the next tier-data update and cannot be told apart from custom watches.

Consequences: the T0 watch follows tier-data updates without a reset (holders of a right newly
added to the watch are not alerted, as for any watch; a custom role that turns T0 in the
tenant is the exception, ADR 0025); delegated grants on Microsoft Graph are
not read, since the tier data tiers application permissions only. The basis is a documentation
review of Microsoft's notifications as of 2026-11, not a live test.

Amended 2026-12-06 (ADR 0026): custom Permission Watches and Permission Check are core.
