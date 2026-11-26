import { lazy } from "react";
import { Navigate, Route, Routes, useParams } from "react-router-dom";
import { RedirectIfAuthed, RequireAdmin, RequireAuth } from "@/app/auth";
import { AppShell } from "@/app/AppShell";
import { SetupPage } from "@/pages/SetupPage";
import { LoginPage } from "@/pages/LoginPage";
import { InvitePage } from "@/pages/InvitePage";
import { HomePage } from "@/pages/HomePage";
import { MorePage } from "@/pages/MorePage";
import { LedgerPage } from "@/features/ledger/LedgerPage";
import { ChatPage } from "@/features/chat/ChatPage";

// 자주 열지 않는 화면(학습 · 책 · 읽기 · 시간표 · 설정)은 열 때에야 받는다: 처음 여는 데 받는 코드를 줄인다.
// 기다리는 동안은 셸(AppShell)의 Suspense 가 자리를 채운다
const LedgerSettingsPage = lazy(() => import("@/features/ledger/LedgerSettingsPage").then((m) => ({ default: m.LedgerSettingsPage })));
const StudyHomePage = lazy(() => import("@/features/study/StudyHomePage").then((m) => ({ default: m.StudyHomePage })));
const StudyPage = lazy(() => import("@/features/study/StudyPage").then((m) => ({ default: m.StudyPage })));
const StudySessionPage = lazy(() => import("@/features/study/StudySessionPage").then((m) => ({ default: m.StudySessionPage })));
const BooksPage = lazy(() => import("@/features/book/BooksPage").then((m) => ({ default: m.BooksPage })));
const BookPage = lazy(() => import("@/features/book/BookPage").then((m) => ({ default: m.BookPage })));
const ReadingsPage = lazy(() => import("@/features/reading/ReadingsPage").then((m) => ({ default: m.ReadingsPage })));
const ReadingPage = lazy(() => import("@/features/reading/ReadingPage").then((m) => ({ default: m.ReadingPage })));
const AcademiesPage = lazy(() => import("@/features/academy/AcademiesPage").then((m) => ({ default: m.AcademiesPage })));
const TimetablesPage = lazy(() => import("@/features/timetable/TimetablesPage").then((m) => ({ default: m.TimetablesPage })));
const TimetablePage = lazy(() => import("@/features/timetable/TimetablePage").then((m) => ({ default: m.TimetablePage })));
const TimetableRefPage = lazy(() => import("@/features/timetable/RefPage").then((m) => ({ default: m.TimetableRefPage })));
const NeisSettingsPage = lazy(() => import("@/pages/NeisSettingsPage").then((m) => ({ default: m.NeisSettingsPage })));
const MolitSettingsPage = lazy(() => import("@/pages/MolitSettingsPage").then((m) => ({ default: m.MolitSettingsPage })));
const SettingsPage = lazy(() => import("@/pages/SettingsPage").then((m) => ({ default: m.SettingsPage })));
const MembersPage = lazy(() => import("@/pages/MembersPage").then((m) => ({ default: m.MembersPage })));
const SystemPage = lazy(() => import("@/pages/SystemPage").then((m) => ({ default: m.SystemPage })));
const AiSettingsPage = lazy(() => import("@/pages/AiSettingsPage").then((m) => ({ default: m.AiSettingsPage })));
const FishSettingsPage = lazy(() => import("@/pages/FishSettingsPage").then((m) => ({ default: m.FishSettingsPage })));

/** 문제집 채점이 학습의 하위 메뉴로 옮겨 갔다: 옛 주소(/study/<기록>)로 들어오면 새 자리로 보낸다 */
function OldStudySession() {
  const { id = "" } = useParams();
  return <Navigate to={"/study/grade/" + id} replace />;
}

/** 시간표가 학습의 하위 메뉴로 옮겨 갔다: 옛 주소(/timetable/…)로 들어오면 새 자리로 보낸다 */
function OldTimetable({ refs = false }: { refs?: boolean }) {
  const { id = "" } = useParams();
  return <Navigate to={`/study/timetable/${refs ? "refs/" : ""}${id}`} replace />;
}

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
        <Route path="more" element={<MorePage />} />
        <Route path="ledger" element={<LedgerPage />} />
        <Route path="ledger/settings" element={<LedgerSettingsPage />} />
        <Route path="study" element={<StudyHomePage />} />
        <Route path="study/grade" element={<StudyPage />} />
        <Route path="study/grade/:id" element={<StudySessionPage />} />
        <Route path="study/books" element={<BooksPage />} />
        <Route path="study/books/:id" element={<BookPage />} />
        <Route path="study/reading" element={<ReadingsPage />} />
        <Route path="study/reading/:id" element={<ReadingPage />} />
        <Route path="study/:id" element={<OldStudySession />} />
        <Route path="study/timetable" element={<TimetablesPage />} />
        <Route path="study/timetable/refs/:id" element={<TimetableRefPage />} />
        <Route path="study/timetable/:id" element={<TimetablePage />} />
        <Route path="study/academies" element={<AcademiesPage />} />
        {/* 시간표가 학습의 하위 메뉴로 옮겨 갔다: 옛 주소로 들어오면 새 자리로 보낸다 */}
        <Route path="timetable" element={<Navigate to="/study/timetable" replace />} />
        <Route path="timetable/refs/:id" element={<OldTimetable refs />} />
        <Route path="timetable/:id" element={<OldTimetable />} />
        <Route path="chat" element={<ChatPage />} />
        <Route path="chat/:roomId" element={<ChatPage />} />
        <Route path="settings" element={<SettingsPage />} />
        {/* 분류 편집이 가계부 설정으로 옮겨 갔다: 옛 주소로 들어오면 새 자리로 보낸다 */}
        <Route
          path="settings/ledger-categories"
          element={<Navigate to="/ledger/settings" replace />}
        />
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
          path="settings/fish-audio"
          element={
            <RequireAdmin>
              <FishSettingsPage />
            </RequireAdmin>
          }
        />
        <Route
          path="settings/molit"
          element={
            <RequireAdmin>
              <MolitSettingsPage />
            </RequireAdmin>
          }
        />
        <Route
          path="settings/neis"
          element={
            <RequireAdmin>
              <NeisSettingsPage />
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
