import { useState, type FormEvent } from "react";
import { Link, useNavigate } from "react-router-dom";
import { useMutation, useQuery } from "@tanstack/react-query";
import { ChevronRight, CircleAlert, Plus, Search } from "lucide-react";
import {
  NEIS_OFFICES,
  TIMETABLE_NOTE_MAX,
  TIMETABLE_TITLE_MAX,
  type NeisAcademy,
} from "@famtable/shared";
import { api, errorMessage } from "@/lib/api";
import { PageHeader } from "@/components/PageHeader";
import { Panel } from "@/components/Panel";
import { EmptyState, ListSkeleton } from "@/components/States";
import { Alert, AlertDescription } from "@/components/reui/alert";
import { Badge } from "@/components/reui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Field, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupInput,
} from "@/components/ui/input-group";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemGroup,
  ItemTitle,
} from "@/components/ui/item";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { Spinner } from "@/components/ui/spinner";
import type { EntryPreset } from "@/features/timetable/EntryDialog";
import {
  NeisOffAlert,
  Notice,
  TIMETABLE_PATH,
  tablePath,
  timetableKeys,
} from "@/features/timetable/parts";
import { won } from "@/lib/format";

/**
 * 학원 정보 (학습의 하위 메뉴): 학원과 교습소를 찾아 보고, 고른 학원을 시간표에 넣는다.
 * 지금은 나이스(NEIS) 교육정보 개방 포털의 "학원교습소정보"만 쓴다: 이름, 분야와 과정, 주소, 전화, (공개한 곳의) 수강료.
 * 네이버와 카카오의 장소 정보(위치, 지도, 링크)는 뒤에 붙일 자리다 (PLAN.md).
 * 나이스에는 수업하는 요일과 시각이 없다: 시간표에 넣을 때는 학원의 이름을 채운 "직접 넣기" 창에서 요일과 시각을 고른다.
 *
 * 부품: 찾는 칸은 Field 와 InputGroup(ReUI 의 input-group 예제 "Action Button", c-input-group-10 의 구성),
 * 결과는 테두리 있는 Item 의 목록(item 예제 "File Rows", c-item-6: 이름과 배지, 설명, 오른쪽의 단추)
 */

export const ACADEMY_PATH = "/study/academies";

/** 이 기기에 적어 두는 것: 지난번에 고른 교육청과 구·군 */
const SAVED_KEY = "famtable.academySearch";
interface Saved {
  office: string;
  zone: string;
}
function readSaved(): Saved {
  try {
    const saved = JSON.parse(localStorage.getItem(SAVED_KEY) ?? "null") as Partial<Saved> | null;
    if (saved && NEIS_OFFICES.some((o) => o.code === saved.office))
      return { office: saved.office!, zone: typeof saved.zone === "string" ? saved.zone : "" };
  } catch {
    /* 읽지 못하면 처음처럼 */
  }
  return { office: NEIS_OFFICES[0].code, zone: "" };
}

/** 한 줄에 보일 수강료의 수 (더 있으면 "외 N개") */
const FEES_SHOWN = 3;

/** 고른 학원을 넣을 시간표를 고른다: 그 시간표로 가서, 학원의 이름을 채운 "직접 넣기" 창을 연다 */
function PickTableDialog({ academy, onClose }: { academy: NeisAcademy; onClose: () => void }) {
  const navigate = useNavigate();
  const tables = useQuery({ queryKey: timetableKeys.list, queryFn: api.timetables.list });
  const preset: EntryPreset = {
    title: academy.name.slice(0, TIMETABLE_TITLE_MAX),
    note: [academy.courses, academy.phone].filter(Boolean).join(" · ").slice(0, TIMETABLE_NOTE_MAX),
  };
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{academy.name} 넣기</DialogTitle>
          <DialogDescription>
            넣을 시간표를 고르면, 그 시간표에서 요일과 시각을 정해 넣습니다.
          </DialogDescription>
        </DialogHeader>
        {tables.isPending ? (
          <ListSkeleton rows={2} />
        ) : tables.isError ? (
          <Alert variant="destructive">
            <CircleAlert />
            <AlertDescription>{errorMessage(tables.error)}</AlertDescription>
          </Alert>
        ) : tables.data.length === 0 ? (
          <Notice
            action={
              <Button asChild variant="outline" size="xs">
                <Link to={TIMETABLE_PATH}>시간표로 가기</Link>
              </Button>
            }
          >
            아직 시간표가 없습니다. 시간표를 먼저 만들어 주세요.
          </Notice>
        ) : (
          <ItemGroup aria-label="시간표" className="gap-2">
            {tables.data.map((t) => (
              <Item key={t.id} asChild variant="outline" className="hover:bg-muted cursor-pointer">
                <button
                  type="button"
                  className="text-left"
                  onClick={() => navigate(tablePath(t.id), { state: { preset } })}
                >
                  <ItemContent className="min-w-0">
                    <ItemTitle>
                      <span className="truncate">{t.title}</span>
                    </ItemTitle>
                    <ItemDescription className="text-xs">{t.entries.length}칸</ItemDescription>
                  </ItemContent>
                  <ItemActions>
                    <ChevronRight className="text-muted-foreground size-4" />
                  </ItemActions>
                </button>
              </Item>
            ))}
          </ItemGroup>
        )}
      </DialogContent>
    </Dialog>
  );
}

export function AcademiesPage() {
  const status = useQuery({ queryKey: ["neis", "status"], queryFn: api.neis.status });
  const [saved] = useState(readSaved);
  const [office, setOffice] = useState(saved.office);
  const [zone, setZone] = useState(saved.zone);
  const [name, setName] = useState("");
  /** 시간표에 넣으려고 고른 학원 */
  const [picked, setPicked] = useState<NeisAcademy | null>(null);
  const search = useMutation({
    mutationFn: () => api.neis.academies({ office, zone: zone.trim(), q: name.trim() }),
    onSuccess: () => {
      try {
        localStorage.setItem(SAVED_KEY, JSON.stringify({ office, zone: zone.trim() }));
      } catch {
        /* 적어 두지 못해도 찾은 것은 그대로다 */
      }
    },
  });
  const ready = name.trim().length >= 2;

  function submit(e: FormEvent) {
    e.preventDefault();
    if (ready && !search.isPending) search.mutate();
  }

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        back={{ to: "/study", label: "학습" }}
        title="학원 정보"
        description="나이스(NEIS)에 등록된 학원과 교습소를 찾아 보고, 시간표에 넣습니다."
      />

      {status.isPending ? (
        <ListSkeleton rows={2} />
      ) : !status.data?.enabled ? (
        <NeisOffAlert />
      ) : (
        <>
          <Panel as="form" onSubmit={submit}>
            <FieldGroup className="gap-4">
              <div className="grid grid-cols-2 gap-3">
                <Field>
                  <FieldLabel htmlFor="academy-office">교육청</FieldLabel>
                  <NativeSelect
                    id="academy-office"
                    value={office}
                    onChange={(e) => setOffice(e.target.value)}
                  >
                    {NEIS_OFFICES.map((o) => (
                      <NativeSelectOption key={o.code} value={o.code}>
                        {o.name}
                      </NativeSelectOption>
                    ))}
                  </NativeSelect>
                </Field>
                <Field>
                  <FieldLabel htmlFor="academy-zone">구·군 (안 적어도 됨)</FieldLabel>
                  <Input
                    id="academy-zone"
                    autoComplete="off"
                    maxLength={20}
                    placeholder="강남구"
                    value={zone}
                    onChange={(e) => setZone(e.target.value)}
                  />
                </Field>
              </div>
              <Field>
                <FieldLabel htmlFor="academy-name">학원 이름</FieldLabel>
                <InputGroup>
                  <InputGroupInput
                    id="academy-name"
                    autoComplete="off"
                    maxLength={30}
                    placeholder="이름의 한 부분만 적어도 됩니다"
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                  />
                  <InputGroupAddon align="inline-end">
                    <InputGroupButton
                      type="submit"
                      variant="secondary"
                      disabled={!ready || search.isPending}
                    >
                      {search.isPending ? <Spinner /> : <Search />}
                      찾기
                    </InputGroupButton>
                  </InputGroupAddon>
                </InputGroup>
              </Field>
            </FieldGroup>
          </Panel>

          {search.isError && (
            <Alert variant="destructive">
              <CircleAlert />
              <AlertDescription>{errorMessage(search.error)}</AlertDescription>
            </Alert>
          )}
          {search.data &&
            (search.data.length === 0 ? (
              <EmptyState
                title="찾은 학원이 없습니다."
                description="이름을 짧게 적거나, 교육청과 구·군을 확인해 보세요."
              />
            ) : (
              <section className="flex flex-col gap-3">
                <h2 className="text-muted-foreground text-sm font-medium">
                  찾은 학원 {search.data.length}곳
                </h2>
                <ItemGroup aria-label="찾은 학원" className="gap-2">
                  {search.data.map((a) => (
                    <Item key={a.id} variant="outline">
                      <ItemContent className="min-w-0">
                        <ItemTitle className="w-full">
                          <span className="truncate">{a.name}</span>
                          {a.kind && <Badge variant="outline">{a.kind}</Badge>}
                        </ItemTitle>
                        {(a.realm || a.courses) && (
                          <ItemDescription>
                            {[a.realm, a.courses].filter(Boolean).join(" · ")}
                          </ItemDescription>
                        )}
                        <ItemDescription className="text-xs">
                          {[a.address, a.phone].filter(Boolean).join(" · ")}
                        </ItemDescription>
                        {a.fees.length > 0 && (
                          <ItemDescription className="text-xs">
                            수강료{" "}
                            {a.fees
                              .slice(0, FEES_SHOWN)
                              .map((f) => `${f.name} ${won(f.fee)}`)
                              .join(", ")}
                            {a.fees.length > FEES_SHOWN && ` 외 ${a.fees.length - FEES_SHOWN}개`}
                          </ItemDescription>
                        )}
                      </ItemContent>
                      <ItemActions>
                        <Button
                          variant="outline"
                          size="sm"
                          aria-label={`${a.name} 시간표에 넣기`}
                          onClick={() => setPicked(a)}
                        >
                          <Plus />
                          시간표에
                        </Button>
                      </ItemActions>
                    </Item>
                  ))}
                </ItemGroup>
              </section>
            ))}
        </>
      )}

      {picked && <PickTableDialog academy={picked} onClose={() => setPicked(null)} />}
    </div>
  );
}
