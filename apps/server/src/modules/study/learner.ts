import { studyAgeLabel, type StudyProfile, type User } from "@famtable/shared";
import { one, run } from "../../db/index.js";

/**
 * 학습자의 나이: 구성원이 설정에서 고른 학습 연령. 학습의 모든 기능(문제집 채점의 풀이·조언·질문의 답,
 * 책 번역의 번역문·낱말 설명)이 설명의 눈높이를 여기에 맞춘다.
 *
 * AI 에는 두 군데로 알린다:
 *  - 지시문(system)에는 늘 같은 규칙(LEARNER_RULE)을 넣고
 *  - 그때그때의 나이는 사용자 메시지(learnerLines)에 넣는다
 * 지시문이 사람마다 달라지면 NAS 방식에서 미리 띄워 둔 Claude Code 를 쓰지 못한다 (core/ai 의 AiJsonRequest.system).
 */

/** 지시문에 넣는 규칙 (설명을 만드는 모든 지시문의 "규칙:" 아래에 한 줄로 넣는다) */
export const LEARNER_RULE = `- 사용자 메시지에 "학습자의 나이"가 적혀 있으면, 학습자에게 하는 말(풀이, 설명, 조언, 답)을 그 나이의 학습자가 혼자 듣고 이해할 수 있게 씁니다. 그 나이에 배우는 낱말과 짧은 문장을 쓰고, 아직 배우지 않았을 말이나 개념은 쉬운 말로 풀거나 가까이에서 볼 수 있는 예를 듭니다. 쉽게 쓰더라도 내용이 틀려지게 줄이지는 않습니다. 성인이면 아이에게 하듯 풀어 쓰지 않고 정확한 말로 간결하게 씁니다. 나이가 적혀 있지 않으면 따로 맞추지 않습니다.`;

/** 구성원이 고른 학습 연령. 정하지 않았으면 null */
export function studyAgeOf(userId: string): number | null {
  return one<{ study_age: number | null }>("SELECT study_age FROM users WHERE id = ?", userId)?.study_age ?? null;
}

/** 사용자 메시지에 넣는 줄: 나이를 정했으면 한 줄, 아니면 없음 */
export function learnerLines(age: number | null): string[] {
  return age === null ? [] : [`학습자의 나이: ${studyAgeLabel(age)}`];
}

export function getStudyProfile(user: User): StudyProfile {
  return { age: studyAgeOf(user.id) };
}

export function setStudyProfile(user: User, profile: StudyProfile): StudyProfile {
  run("UPDATE users SET study_age = ? WHERE id = ?", profile.age, user.id);
  return getStudyProfile(user);
}
