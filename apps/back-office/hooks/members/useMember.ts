import { useQuery } from '@tanstack/react-query';
import { MembersQueryKeys } from './constants/queryKeys';
import api from '../../utils/api';

interface IMemberResponse {
  uid: string;
  name: string;
  imageUid?: string;
  image?: {
    uid: string;
    url: string;
  };
  email: string;
  isSubscribedToNewsletter: boolean;
  memberRoles?: { name: string }[];
  teamOrProjectURL?: string;
  locationUid?: string;
  location?: {
    uid: string;
    city: string;
    country: string;
    region?: string;
  };
  teamMemberRoles: Array<{
    investmentTeam?: boolean;
    teamUid?: string;
    role?: string;
    team?: {
      uid: string;
      name: string;
    };
  }>;
  projectContributions: [];
  linkedinProfile?: string;
  // Other fields that might be present
  bio?: string;
  aboutYou?: string;
  discordHandler?: string;
  githubHandler?: string;
  linkedinHandler?: string;
  officeHours?: string;
  hasInactiveEmail?: boolean;
  isServiceAccount?: boolean;
  canViewCandidates?: boolean;
}

export const getMemberInfo = async (memberUid: string, authToken?: string) => {
  const { data } = await api.get(`/v1/admin/members/${memberUid}`, {
    headers: authToken ? { authorization: `Bearer ${authToken}` } : undefined,
  });

  if (!data) {
    return;
  }

  const teamMemberRoles = (data.teamMemberRoles ?? []).map((tm: any) => {
    return {
      teamTitle: tm.team?.name ?? '',
      teamUid: tm.teamUid,
      role: tm.role,
      investmentTeam: tm.investmentTeam || false,
    };
  });

  const skills = (data.skills ?? []).map((sk: any) => {
    return {
      id: sk.uid,
      name: sk.title,
    };
  });

  const projectContributions = (data.projectContributions ?? []).map((pc: any) => {
    return {
      uid: pc.uid,
      role: pc?.role,
      projectName: pc?.project?.name ?? '',
      projectUid: pc?.project?.uid,
      startDate: pc?.startDate,
      endDate: pc?.endDate,
      description: pc?.description ?? '',
      currentProject: pc?.currentProject ?? false,
    };
  });

  const formatted = {
    ...data,
    imageUrl: data?.image?.url,
    moreDetails: data.moreDetails ?? '',
    openToWork: data.openToWork ?? false,
    officeHours: data.officeHours ?? '',
    projectContributions: projectContributions,
    teamMemberRoles: teamMemberRoles,
    skills: skills,
    roles: (data.memberRoles ?? []).map((r: any) => r.name),
  };

  return formatted;
};

async function fetcher(uid: string | undefined, authToken?: string) {
  if (!uid) {
    return;
  }

  return await getMemberInfo(uid, authToken);
}

export function useMember(uid: string | undefined, authToken?: string, enabled = true) {
  return useQuery({
    queryKey: [MembersQueryKeys.GET_MEMBER, uid],
    queryFn: () => fetcher(uid, authToken),
    enabled: enabled && Boolean(uid),
  });
}
