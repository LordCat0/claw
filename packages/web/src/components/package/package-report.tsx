import { Button } from '@base-ui/react/button';
import { Dialog } from '@base-ui/react/dialog';
import { SignInButton, useAuth } from '@clerk/react';
import { useMutation } from '@tanstack/react-query';
import { T, useGT } from 'gt-react';
import type { TargetedEvent } from 'preact';
import { env } from '../../config';
import * as styles from './package-report.css';

interface PackageReportProps {
  name: string;
}

export default function PackageReport(props: PackageReportProps) {
  const gt = useGT();
  const { getToken, isLoaded, isSignedIn } = useAuth();
  const report = useMutation({
    networkMode: 'always',
    mutationFn: async (form: FormData) => {
      const token = await getToken();
      if (!token) {
        throw new Error('Authentication required');
      }

      const response = await fetch(
        `${env.apiUrl}/packages/${encodeURIComponent(props.name)}/report`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${token}`
          },
          body: JSON.stringify({
            reason: form.get('reason'),
            details: form.get('details')
          })
        }
      );

      if (!response.ok) {
        throw new Error(`Package report failed (${response.status})`);
      }
    }
  });

  if (!isLoaded) {
    return null;
  }

  if (!isSignedIn) {
    return (
      <SignInButton mode="modal">
        <Button className={styles.trigger}>
          <T>Report package</T>
        </Button>
      </SignInButton>
    );
  }

  const submit = (event: TargetedEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!report.isSuccess && !report.isPending) {
      report.mutate(new FormData(event.currentTarget));
    }
  };

  return (
    <Dialog.Root onOpenChange={open => {
      if (open && !report.isPending) {
        report.reset();
      }
    }}>
      <Dialog.Trigger className={styles.trigger}>
        <T>Report package</T>
      </Dialog.Trigger>
      <Dialog.Portal>
        <Dialog.Backdrop className={styles.backdrop} />
        <Dialog.Popup className={styles.popup}>
          <Dialog.Title className={styles.title}>
            {gt('Report {name}', { name: props.name })}
          </Dialog.Title>
          <form className={styles.form} onSubmit={submit}>
            {report.isSuccess ? (
              <p role="status"><T>Report sent.</T></p>
            ) : (
              <>
                <Dialog.Description>
                  <T>Abuse of the reporting system will result in action being taken against your account.</T>
                </Dialog.Description>
                <label className={styles.field}>
                  <T>Reason</T>
                  <select name="reason" defaultValue="" required>
                    <option value="" disabled>{gt('Choose a reason')}</option>
                    <option value="Malware">{gt('Malware')}</option>
                    <option value="Spam">{gt('Spam')}</option>
                    <option value="Copyright infringement">
                      {gt('Copyright infringement')}
                    </option>
                    <option value="Other">{gt('Other')}</option>
                  </select>
                </label>
                <label className={styles.field}>
                  <T>Details (optional)</T>
                  <textarea name="details" rows={4} maxLength={1000} />
                </label>
                {report.isError && (
                  <p role="alert"><T>Could not send the report. Please try again.</T></p>
                )}
              </>
            )}
            <div className={styles.actions}>
              <Dialog.Close className={styles.button}>
                <T>Close</T>
              </Dialog.Close>
              {!report.isSuccess && (
                <Button
                  className={styles.submit}
                  type="submit"
                  disabled={report.isPending}
                >
                  {report.isPending ? <T>Sending…</T> : <T>Send report</T>}
                </Button>
              )}
            </div>
          </form>
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
