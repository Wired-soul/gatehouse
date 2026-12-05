import { DateTime, IANAZone } from "luxon";
import { AppError } from "../errors.js";

const LOCAL_RE =
  /^(?<y>\d{4})-(?<m>\d{2})-(?<d>\d{2})T(?<h>\d{2}):(?<min>\d{2})(?::(?<s>\d{2}))?$/;

export function assertIanaZone(timezone: string): void {
  if (!IANAZone.isValidZone(timezone)) {
    throw new AppError(400, "validation_error", "Unknown timezone");
  }
}

type Parts = {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
};

function parseLocalParts(local: string): Parts {
  const match = LOCAL_RE.exec(local);
  if (!match?.groups) {
    throw new AppError(
      400,
      "validation_error",
      "Local time must look like 2027-03-14T10:00",
    );
  }
  return {
    year: Number.parseInt(match.groups.y, 10),
    month: Number.parseInt(match.groups.m, 10),
    day: Number.parseInt(match.groups.d, 10),
    hour: Number.parseInt(match.groups.h, 10),
    minute: Number.parseInt(match.groups.min, 10),
    second: match.groups.s ? Number.parseInt(match.groups.s, 10) : 0,
  };
}

function matchesWall(dt: DateTime, parts: Parts): boolean {
  return (
    dt.year === parts.year &&
    dt.month === parts.month &&
    dt.day === parts.day &&
    dt.hour === parts.hour &&
    dt.minute === parts.minute &&
    dt.second === parts.second
  );
}

/**
 * Parse a wall-clock local time in an IANA zone.
 * DST gap → invalid_local_time. Fall-back ambiguity → earlier occurrence.
 */
export function localToUtc(
  local: string,
  timezone: string,
): { utcIso: string; local: string } {
  assertIanaZone(timezone);
  const parts = parseLocalParts(local);

  // Collect offsets the zone uses on that calendar day (catches DST transitions).
  const offsets = new Set<number>();
  for (let hour = 0; hour < 24; hour++) {
    const probe = DateTime.fromObject(
      {
        year: parts.year,
        month: parts.month,
        day: parts.day,
        hour,
        minute: 0,
        second: 0,
      },
      { zone: timezone },
    );
    if (probe.isValid) offsets.add(probe.offset);
  }

  const candidates: DateTime[] = [];
  for (const offsetMinutes of offsets) {
    // wall = utc + offset  ⇒  utc = wall_as_utc - offset
    const instant = DateTime.utc(
      parts.year,
      parts.month,
      parts.day,
      parts.hour,
      parts.minute,
      parts.second,
    ).minus({ minutes: offsetMinutes });
    const wall = instant.setZone(timezone);
    if (matchesWall(wall, parts)) {
      candidates.push(instant);
    }
  }

  if (candidates.length === 0) {
    throw new AppError(
      400,
      "invalid_local_time",
      "Local time does not exist in this timezone",
    );
  }

  candidates.sort((a, b) => a.toMillis() - b.toMillis());
  const chosen = candidates[0]; // earlier occurrence on fall-back
  const utcIso = chosen.toUTC().toISO({ suppressMilliseconds: false });
  if (!utcIso) {
    throw new AppError(400, "invalid_local_time", "Invalid local time");
  }
  return { utcIso, local };
}

export function assertEndsAfterStarts(
  startsAtUtc: string,
  endsAtUtc: string,
): void {
  if (DateTime.fromISO(endsAtUtc) <= DateTime.fromISO(startsAtUtc)) {
    throw new AppError(
      400,
      "validation_error",
      "ends_at must be after starts_at",
    );
  }
}
