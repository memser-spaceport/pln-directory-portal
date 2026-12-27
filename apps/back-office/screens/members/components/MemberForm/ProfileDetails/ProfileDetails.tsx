import React from 'react';
import { ProfileImageInput } from '../ProfileImageInput';
import { FormField } from '../../../../../components/FormField';
import { FormDateField } from '../../../../../components/FormDateField';
import { FormAreaField } from '../../../../../components/FormAreaField';
import { FormCheckboxField } from '../../../../../components/FormCheckboxField';

interface Props {
  existingImageUrl?: string;
  showServiceAccountOption?: boolean;
}

export const ProfileDetails = ({ existingImageUrl, showServiceAccountOption = false }: Props) => {
  return (
    <div className="flex flex-col gap-4">
      <div className="flex items-start justify-start gap-3">
        <ProfileImageInput existingImageUrl={existingImageUrl} />
        <FormField name="name" label="Name" placeholder="Name" isRequired />
      </div>
      <div className="flex w-full items-start gap-4">
        <FormField name="email" label="Email" placeholder="Email" isRequired />
        <FormDateField name="joinDate" label="Join Date" />
      </div>
      <FormCheckboxField
        name="hasInactiveEmail"
        label="Email is inactive"
        description="Hides the email from members and excludes this member from job applications and referrals."
      />
      {showServiceAccountOption ? (
        <>
          <FormCheckboxField
            name="isServiceAccount"
            label="Service account"
            description="Hides this account from the public directory, search, and automated emails. Sign-in and assigned access stay the same."
          />
          <FormCheckboxField
            name="canViewCandidates"
            label="Can view Candidates"
            description="Opens the Candidates page for this member. Team leads keep access without this flag."
          />
        </>
      ) : null}
      <div className="items-startq flex gap-4">
        <FormAreaField name="bio" placeholder="Short description" label="Bio" />
      </div>
      <div className="items-startq flex gap-4">
        <FormAreaField name="aboutYou" placeholder="Tell us a bit about you" label="Tell us a bit about you" />
      </div>
    </div>
  );
};
