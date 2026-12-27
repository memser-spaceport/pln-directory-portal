import { useMutation, useQueryClient } from '@tanstack/react-query';
import api from '../../utils/api';
import { MembersQueryKeys } from './constants/queryKeys';

interface MutationParams {
  uid: string;
  authToken: string;
  payload: {
    imageUid?: string;
    name: string;
    email: string;
    joinDate: string;
    bio: string;
    aboutYou: string;
    country: string;
    region: string;
    city: string;
    skills: string[];
    teamOrProjectURL: string;
    teamAndRoles: {
      teamUid: string;
      role: string;
    }[];
    projectContributions: unknown[];
    linkedinHandler: string;
    discordHandler: string;
    twitterHandler: string;
    blueskyHandler: string;
    telegramHandler: string;
    officeHours: string;
    githubHandler: string;
    hasInactiveEmail?: boolean;
    isServiceAccount?: boolean;
    canViewCandidates?: boolean;
    memberState?: string;
    roleCodes?: string[];
    policyCodes?: string[];
    permissionCodes?: string[];
  };
}

async function mutation({ uid, payload, authToken }: MutationParams) {
  return await api.patch(`/v1/admin/members/${uid}`, { newData: payload }, {
    headers: {
      authorization: `Bearer ${authToken}`,
    },
  });
}

export function useUpdateMember() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: mutation,
    onSuccess: () => {
      queryClient.invalidateQueries({
        queryKey: [MembersQueryKeys.GET_MEMBERS_ACCESS_LEVEL_COUNTS],
      });

      queryClient.invalidateQueries({
        queryKey: [MembersQueryKeys.GET_MEMBERS_LIST],
      });
    },
  });
}
