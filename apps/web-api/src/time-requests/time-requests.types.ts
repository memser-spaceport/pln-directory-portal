export type TimeRequester = {
  uid: string;
  name: string;
  email: string;
  role: string | null;
  teamMemberRoles: { mainTeam: boolean; team: { name: string } }[];
};

export type TimeRequestTarget = {
  uid: string;
  name: string;
  email: string | null;
  officeHours: string | null;
};

export interface TimeRequestDelivery {
  uid: string;
  requester: TimeRequester;
  target: TimeRequestTarget;
  message: string;
}

export interface RenderedTimeRequestEmail {
  subject: string;
  html: string;
  text: string;
}

export type TimeRequestEmailCopy = {
  subject: string;
  greeting: string;
  intro: string;
  requester: { name: string; initials: string; context: string; profileUrl: string };
  message: string;
  reply: { text: string; url: string };
  setUpUrl: string;
  contactUrl: string;
  preferencesUrl: string;
};
