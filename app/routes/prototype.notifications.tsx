// PROTOTYPE, throwaway: the full Notifications page.
import { DesktopPage } from "~/components/prototype-notification-feed";
import { PhonePage } from "~/components/prototype-phone-feed";

export default function PrototypeNotifications() {
  return (
    <>
      <DesktopPage />
      <PhonePage />
    </>
  );
}
