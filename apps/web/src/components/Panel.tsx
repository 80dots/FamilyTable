import type { HTMLAttributes, ReactNode } from "react";
import { cn } from "@/lib/utils";
import {
  Frame,
  FrameDescription,
  FrameHeader,
  FramePanel,
  FrameTitle,
} from "@/components/reui/frame";

/**
 * 화면의 패널 한 덩어리. ReUI 의 Frame 과 FramePanel 을 한 번에 쓴다 (테두리와 둥글기, 안쪽 여백은 Frame 이 정한다:
 * 화면마다 `rounded-xl border p-4` 를 손으로 적지 않는다).
 *  - as: 안쪽 내용을 감싸는 요소 (form, ul, dl, section …). className 과 나머지 속성은 그 요소에 간다
 *  - flush: 안쪽 여백을 없앤다. 줄마다 제 여백을 가진 목록(ul 의 줄들)을 넣을 때 쓴다
 *  - title, description: 패널의 머리글 (Frame 의 머리 자리에 놓인다)
 */
export function Panel({
  as: Tag = "div",
  flush = false,
  spacing = "default",
  title,
  description,
  frameClassName,
  className,
  children,
  ...props
}: Omit<HTMLAttributes<HTMLElement>, "title"> & {
  as?: "div" | "section" | "form" | "ul" | "ol" | "dl" | "details";
  flush?: boolean;
  spacing?: "sm" | "default" | "lg";
  title?: ReactNode;
  description?: ReactNode;
  /** 바깥 틀(Frame)에 줄 클래스: 폭이나 놓이는 자리 */
  frameClassName?: string;
}) {
  return (
    <Frame spacing={spacing} className={frameClassName}>
      {(title || description) && (
        <FrameHeader>
          {title && <FrameTitle>{title}</FrameTitle>}
          {description && <FrameDescription>{description}</FrameDescription>}
        </FrameHeader>
      )}
      <FramePanel className={cn(flush && "p-0")}>
        <Tag className={className} {...props}>
          {children}
        </Tag>
      </FramePanel>
    </Frame>
  );
}
