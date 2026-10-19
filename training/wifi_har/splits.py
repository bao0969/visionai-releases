"""Deterministic grouped protocols, including explicit calibration adaptation."""
from dataclasses import dataclass


@dataclass
class Fold:
    name: str
    train: list[int]
    val: list[int]
    test: list[int]
    calibration: dict[str, int]
    calibration_reserved: list[int]


def assert_disjoint(records, fold):
    seen = {}
    for split in ("train", "val", "test", "calibration_reserved"):
        for i in getattr(fold, split):
            session = records[i].session
            if session in seen and seen[session] != split:
                raise ValueError(f"session crosses splits: {session}: {seen[session]} / {split}")
            seen[session] = split
    groups = [{(records[i].dataset, records[i].group) for i in getattr(fold, split)}
              for split in ("train", "val", "test")]
    if groups[0] & groups[1] or groups[0] & groups[2] or groups[1] & groups[2]:
        raise ValueError("subject/environment group crosses splits")


def build_folds(records):
    folds = []
    buet = [i for i, r in enumerate(records) if r.dataset == "buet"]
    esp = [i for i, r in enumerate(records) if r.dataset == "espectre"]
    envs = sorted({records[i].environment for i in esp})
    if len(envs) < 3:
        raise ValueError("Need >=3 environments for test + environment-held-out validation")
    for k in range(1, 4):
        test_groups = {f"S0{k}", f"empty-fold-{k}"}
        v = k % 3 + 1
        val_groups = {f"S0{v}", f"empty-fold-{v}"}
        folds.append(Fold(f"buet_loso_S0{k}", [i for i in buet if records[i].group not in test_groups | val_groups],
                          [i for i in buet if records[i].group in val_groups],
                          [i for i in buet if records[i].group in test_groups], {}, []))
    for k, env in enumerate(envs):
        val = envs[(k + 1) % len(envs)]
        folds.append(Fold(f"espectre_loeo_{env}", [i for i in esp if records[i].environment not in (env, val)],
                          [i for i in esp if records[i].environment == val],
                          [i for i in esp if records[i].environment == env], {}, []))
    folds.append(Fold("buet_to_espectre", [i for i in buet if records[i].group not in {"S03", "empty-fold-3"}],
                      [i for i in buet if records[i].group in {"S03", "empty-fold-3"}], esp.copy(), {}, []))
    folds.append(Fold("espectre_to_buet", [i for i in esp if records[i].environment != envs[-1]],
                      [i for i in esp if records[i].environment == envs[-1]], buet.copy(), {}, []))
    for fold in folds:
        rooms = {records[i].board_room for i in fold.test}
        for room in sorted(rooms):
            # Strict training-only calibration whenever the receiver/room exists.
            candidates = [i for i in fold.train if records[i].board_room == room and records[i].label == 0]
            adapted = not candidates
            if adapted:
                candidates = [i for i in fold.test if records[i].board_room == room and records[i].label == 0]
            if not candidates:
                continue
            roles = {"selection": 0, "train": 1, "holdout": 2}
            selected = min(candidates, key=lambda i: (roles.get(records[i].role, 3), records[i].id))
            fold.calibration[room] = selected
            if adapted:
                # Reserve BOTH receivers if this is a paired BUET session.
                session = records[selected].session
                removed = [i for i in fold.test if records[i].session == session]
                fold.calibration_reserved.extend(removed)
                fold.test = [i for i in fold.test if i not in removed]
        # A paired receiver removed above still needs its own baseline.
        for i in fold.calibration_reserved:
            fold.calibration.setdefault(records[i].board_room, i)
        assert_disjoint(records, fold)
    return folds
