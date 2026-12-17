// The renderer harness has no portal layout. Exercise the production trigger,
// loading states and selection callbacks while substituting Radix's popup.
module.exports = `
import React from "react";
const Context = React.createContext(null);
export function Select({children,...props}) {
  return React.createElement(Context.Provider,{value:props},children);
}
export function SelectTrigger({children,...props}) {
  const ctx=React.useContext(Context);
  return React.createElement("button",{...props,disabled:ctx.disabled,onClick:()=>ctx.onOpenChange(!ctx.open)},children);
}
export function SelectValue({placeholder,children}) {
  return children || placeholder;
}
export function SelectContent({children}) {
  return React.useContext(Context).open ? children : null;
}
export function SelectItem({value,children}) {
  const ctx=React.useContext(Context);
  return React.createElement("button",{"data-model":value,onClick:()=>{ctx.onValueChange(value);ctx.onOpenChange(false);}},children);
}
`;
