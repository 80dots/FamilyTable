import { Navigate, Route, Routes } from "react-router-dom";
import { RedirectIfAuthed, RequireAdmin, RequireAuth } from "@/app/auth";
import { AppShell } from "@/app/AppShell";
import { SetupPage } from "@/pages/SetupPage";
import { LoginPage } from "@/pages/LoginPage";
import { InvitePage } from "@/pages/InvitePage";
import { HomePage } from "@/pages/HomePage";
import { LedgerPage } from "@/features/ledger/LedgerPage";
import { LedgerSettingsPage } from "@/features/ledger/LedgerSettingsPage";
import { SettingsPage } from "@/pages/SettingsPage";
import { MembersPage } from "@/pages/MembersPage";
import { SystemPage } from "@/pages/SystemPage";
import { AiSettingsPage } from "@/pages/AiSettingsPage";

export default function App() {
  return (
    <Routes>
      <Route path="/setup" element={<SetupPage />} />
      <Route
        path="/login"
        element={
          <RedirectIfAuthed>
            <LoginPage />
          </RedirectIfAuthed>
        }
      />
      <Route path="/invite/:token" element={<InvitePage />} />
      <Route
        element={
          <RequireAuth>
            <AppShell />
          </RequireAuth>
        }
      >
        <Route index element={<HomePage />} />
        <Route path="ledger" element={<LedgerPage />} />
        <Route path="ledger/settings" element={<LedgerSettingsPage />} />
        <Route path="settings" element={<SettingsPage />} />
        {/* 분류 편집이 가계부 설정으로 옮겨 갔다: 옛 주소로 들어오면 새 자리로 보낸다 */}
        <Route path="settings/ledger-categories" element={<Navigate to="/ledger/settings" replace />} />
        <Route
          path="settings/members"
          element={
            <RequireAdmin>
              <MembersPage />
            </RequireAdmin>
          }
        />
        <Route
          path="settings/ai"
          element={
            <RequireAdmin>
              <AiSettingsPage />
            </RequireAdmin>
          }
        />
        <Route
          path="settings/system"
          element={
            <RequireAdmin>
              <SystemPage />
            </RequireAdmin>
          }
        />
      </Route>
      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
  );
}
