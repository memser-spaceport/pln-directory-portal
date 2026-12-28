import React, { useEffect, useMemo } from 'react';

import s from './MemberForm.module.scss';
import { CloseIcon } from '../icons';
import { FormProvider, useForm, Resolver } from 'react-hook-form';
import { StatusSelector } from './StatusSelector';
import { TMemberForm } from '../../types/member';
import { ProfileDetails } from './ProfileDetails/ProfileDetails';
import { ProfileLocationInput } from './ProfileLocationInput';
import { AdditionalDetails } from './AdditionalDetails/AdditionalDetails';
import { ContactDetails } from './ContactDetails/ContactDetails';
import { RbacSection } from './RbacSection/RbacSection';
import { PolicyOption } from './RbacSection/PolicyMultiSelect/PolicyMultiSelect';
import { yupResolver } from '@hookform/resolvers/yup';
import { memberFormSchema } from './helpers';
import { useRbacPermissions } from '../../../../hooks/access-control/useRbacPermissions';
import { usePoliciesList } from '../../../../hooks/access-control/usePoliciesList';

interface Props {
  onClose: () => void;
  title: string;
  desc: string;
  onSubmit: (data: TMemberForm) => Promise<void>;
  initialData?: TMemberForm;
  existingImageUrl?: string;
  authToken?: string;
  showRbacSection?: boolean;
}

export const MemberForm = ({
  onClose,
  title,
  desc,
  onSubmit,
  initialData,
  existingImageUrl,
  authToken,
  showRbacSection = false,
}: Props) => {
  const isAddNew = !initialData;

  const emptyDefaults: TMemberForm = {
    memberStateStatus: null,
    rbacPolicies: [],
    rbacExceptions: [],
    image: null,
    name: '',
    email: '',
    joinDate: null,
    bio: '',
    aboutYou: '',
    country: '',
    state: '',
    city: '',
    skills: [],
    discord: '',
    github: '',
    linkedin: '',
    officeHours: '',
    hasInactiveEmail: false,
    isServiceAccount: false,
    canViewCandidates: false,
    telegram: '',
    twitter: '',
    bluesky: '',
    investorProfile: {
      investmentFocus: [],
      typicalCheckSize: null,
      secRulesAccepted: false,
      type: null,
      investInStartupStages: [],
      investInFundTypes: [],
    },
    teamsAndRoles: [],
    teamOrProjectURL: '',
  };

  const methods = useForm<TMemberForm>({
    defaultValues: initialData ?? emptyDefaults,
    resolver: yupResolver(memberFormSchema) as Resolver<TMemberForm>,
  });
  const {
    handleSubmit,
    reset,
    formState: { isSubmitting },
  } = methods;

  useEffect(() => {
    if (initialData) {
      reset(initialData);
    }
  }, [initialData, reset]);

  const { data: policiesData, isLoading: policiesLoading } = usePoliciesList({ authToken });
  const { data: rbacPermissionsData, isLoading: permsLoading } = useRbacPermissions({ authToken });
  const isLoadingOptions = policiesLoading || permsLoading;

  const policyOptions = useMemo<PolicyOption[]>(
    () =>
      (policiesData ?? [])
        .filter((p) => p.role && p.group)
        .map((p) => ({ label: p.name, value: p.code, role: p.role, group: p.group })),
    [policiesData]
  );

  const exceptionsOptions = useMemo(() => {
    const grouped = new Map<
      string,
      Array<{ label: string; value: string; module: string; description?: string | null }>
    >();
    for (const permission of rbacPermissionsData ?? []) {
      const module = permission.module || 'Other';
      const option = {
        label: permission.code,
        value: permission.code,
        module,
        description: permission.description ?? null,
      };
      const current = grouped.get(module);
      if (current) {
        current.push(option);
      } else {
        grouped.set(module, [option]);
      }
    }

    return Array.from(grouped.entries())
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([module, options]) => ({
        label: module,
        options: options.sort((a, b) => a.label.localeCompare(b.label)),
      }));
  }, [rbacPermissionsData]);

  return (
    <div className={s.modal}>
      <div className={s.modalContent}>
        <button type="button" className={s.closeButton} onClick={onClose}>
          <CloseIcon />
        </button>
        <div className="m-0 flex h-fit w-full flex-col gap-1 border-b-[1px] border-b-gray-200 p-5">
          <h4 className="text-xl">{title}</h4>
          <p className="text-sm text-[#455468]">{desc}</p>
        </div>

        <FormProvider {...methods}>
          <form
            noValidate
            onSubmit={handleSubmit(onSubmit)}
            className="flex w-full flex-1 flex-col gap-4 p-6"
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
              }
            }}
          >
            {showRbacSection ? (
              <RbacSection
                policyOptions={policyOptions}
                exceptionsOptions={exceptionsOptions}
                isLoadingOptions={isLoadingOptions}
              />
            ) : (
              <StatusSelector isAddNew={isAddNew} />
            )}
            <ProfileDetails existingImageUrl={existingImageUrl} showServiceAccountOption={showRbacSection} />
            <hr className="border-gray-200 dark:border-gray-200" />
            <ProfileLocationInput />
            <hr className="border-gray-200 dark:border-gray-200" />
            <AdditionalDetails />
            <hr className="border-gray-200 dark:border-gray-200" />
            <ContactDetails />
            <div className="mt-auto flex w-full justify-between gap-4 border-t-[1px] border-t-gray-200 pt-5">
              <button
                type="button"
                className={s.secondaryBtn}
                onClick={() => {
                  reset();
                  onClose();
                }}
              >
                Cancel
              </button>
              <button className={s.primaryBtn} disabled={isSubmitting}>
                {isSubmitting ? 'Processing...' : 'Confirm'}
              </button>
            </div>
          </form>
        </FormProvider>
      </div>
    </div>
  );
};
