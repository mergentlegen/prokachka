export type ProgramHistoryStatus = "on_time" | "active" | "late" | "missed" | "completed" | "locked";
export type ProgramHistoryStepMember = {
  userId: string;
  name: string;
  avatarUrl?: string;
  status: Exclude<ProgramHistoryStatus, "completed">;
  dueAt?: string;
  submittedAt?: string;
  points?: number;
};
export type ProgramHistoryMember = {
  userId: string;
  name: string;
  avatarUrl?: string;
  status: ProgramHistoryStatus;
  currentStep?: number;
  currentTaskTitle?: string;
  dueAt?: string;
  submittedAt?: string;
  points?: number;
};
export type ProgramHistoryStep = {
  id: string;
  title: string;
  position: number;
  maxPoints: number;
  deadlineHours: number;
  members: ProgramHistoryStepMember[];
};
export type ProgramHistory = {
  id: string;
  teamId: string;
  title: string;
  deadlineHours: number;
  isActive: boolean;
  publisherId?: string;
  publisherName?: string;
  createdAt: string;
  steps: ProgramHistoryStep[];
  members: ProgramHistoryMember[];
};

export type PublicationHistoryItem = {
  id: string;
  type: "task" | "program" | "announcement";
  title: string;
  authorId?: string;
  authorName: string;
  teamId: string;
  isActive: boolean;
  createdAt: string;
  updatedAt: string;
  deadlineAt?: string;
  stepCount?: number;
};

/**
 * Program history as it travels from the server to the mentor's page. The full form repeats every participant's
 * name and photo link on every step of every program (166 people × 70 steps ≈ 11 600 entries, 1.5 MB). Here a
 * person is sent once, a step lists only the people who reached it, and the page rebuilds the full form.
 * `unpackProgramHistory(packProgramHistory(x))` equals `x` as JSON.
 */
type Person = [id: string, name: string, avatarUrl?: string];
type PackedStepMember = [member: number, status: ProgramHistoryStepMember["status"], dueAt: string | null, submittedAt: string | null, points: number | null];
type PackedMember = { p: number; s: ProgramHistoryStatus; c?: number; k?: number; t?: string; d?: string; u?: string; x?: number };
type PackedStep = Omit<ProgramHistoryStep, "members"> & { m: PackedStepMember[]; full?: ProgramHistoryStepMember[] };
type PackedProgram = Omit<ProgramHistory, "steps" | "members"> & { steps: PackedStep[]; members: PackedMember[] };
export type PackedProgramHistory = { v: 1; people: Person[]; programs: PackedProgram[] };

const has = <T,>(value: T | undefined): value is T => value !== undefined;

export function packProgramHistory(programs: ProgramHistory[]): PackedProgramHistory {
  const people: Person[] = [];
  const index = new Map<string, number>();
  const person = (member: { userId: string; name: string; avatarUrl?: string }) => {
    let at = index.get(member.userId);
    if (at === undefined) {
      at = people.push(member.avatarUrl ? [member.userId, member.name, member.avatarUrl] : [member.userId, member.name]) - 1;
      index.set(member.userId, at);
    }
    return at;
  };
  const sameAsPerson = (member: { userId: string; name: string; avatarUrl?: string }) => {
    const known = people[index.get(member.userId) ?? -1];
    return Boolean(known) && known[1] === member.name && known[2] === member.avatarUrl;
  };
  return {
    v: 1,
    people,
    programs: programs.map(({ steps, members, ...program }) => {
      const packedMembers = members.map((member): PackedMember => {
        const packed: PackedMember = { p: person(member), s: member.status };
        if (has(member.currentStep)) {
          packed.c = member.currentStep;
          const step = steps.findIndex((item) => item.position === member.currentStep && item.title === member.currentTaskTitle);
          if (step >= 0) packed.k = step;
        }
        if (has(member.currentTaskTitle) && packed.k === undefined) packed.t = member.currentTaskTitle;
        if (has(member.dueAt)) packed.d = member.dueAt;
        if (has(member.submittedAt)) packed.u = member.submittedAt;
        if (has(member.points)) packed.x = member.points;
        return packed;
      });
      return {
        ...program,
        members: packedMembers,
        steps: steps.map(({ members: stepMembers, ...step }): PackedStep => {
          // A step lists the program's people in the program's order; anything else is sent as it is.
          const regular = stepMembers.length === members.length && stepMembers.every((member, at) => member.userId === members[at].userId && sameAsPerson(member)
            && (member.status !== "locked" || (member.dueAt === undefined && member.submittedAt === undefined && member.points === undefined)));
          if (!regular) return { ...step, m: [], full: stepMembers };
          const m: PackedStepMember[] = [];
          stepMembers.forEach((member, at) => {
            if (member.status !== "locked") m.push([at, member.status, member.dueAt ?? null, member.submittedAt ?? null, member.points ?? null]);
          });
          return { ...step, m };
        }),
      };
    }),
  };
}

export function unpackProgramHistory(packed: PackedProgramHistory): ProgramHistory[] {
  const named = ([userId, name, avatarUrl]: Person) => avatarUrl === undefined ? { userId, name } : { userId, name, avatarUrl };
  return packed.programs.map(({ steps, members, ...program }) => {
    const people = members.map((member) => packed.people[member.p]);
    return {
      ...program,
      steps: steps.map(({ m, full, ...step }) => {
        if (full) return { ...step, members: full };
        const reached = new Map(m.map((entry) => [entry[0], entry]));
        return {
          ...step,
          members: people.map((person, at): ProgramHistoryStepMember => {
            const entry = reached.get(at);
            if (!entry) return { ...named(person), status: "locked" };
            const [, status, dueAt, submittedAt, points] = entry;
            return { ...named(person), status, ...(dueAt === null ? {} : { dueAt }), ...(submittedAt === null ? {} : { submittedAt }), ...(points === null ? {} : { points }) };
          }),
        };
      }),
      members: members.map((member): ProgramHistoryMember => {
        const step = member.k === undefined ? undefined : steps[member.k];
        const title = step ? step.title : member.t;
        return {
          ...named(packed.people[member.p]), status: member.s,
          ...(member.c === undefined ? {} : { currentStep: member.c }),
          ...(title === undefined ? {} : { currentTaskTitle: title }),
          ...(member.d === undefined ? {} : { dueAt: member.d }),
          ...(member.u === undefined ? {} : { submittedAt: member.u }),
          ...(member.x === undefined ? {} : { points: member.x }),
        };
      }),
    };
  });
}
