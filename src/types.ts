export type PublicUser = {
  id: string;
  email: string;
  name: string;
};

export type Org = {
  id: string;
  name: string;
  slug: string;
};

export type MembershipRole = "owner" | "staff";
