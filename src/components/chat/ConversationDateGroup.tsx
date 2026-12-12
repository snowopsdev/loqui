import { cn } from "../lib/utils";

interface ConversationDateGroupProps {
  label: string;
}

export default function ConversationDateGroup({ label }: ConversationDateGroupProps) {
  return (
    <div
      className={cn(
        "margin-chat__group px-3 pt-3 pb-1",
        "text-caption text-muted-foreground",
        "select-none"
      )}
    >
      {label}
    </div>
  );
}
