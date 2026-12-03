import {isTeacherDate,type ImportDraft} from './teacher.ts';
export function validateSelectedDrafts(drafts:(ImportDraft&{selected:boolean})[]): {message:string;index:number}|null {
 const selected=drafts.map((d,index)=>({d,index})).filter(x=>x.d.selected);
 if(!selected.length)return{message:'尚未选择事项。请勾选需要导入的安排；标记“已存在”的事项无需重复导入。',index:-1};
 const missing=selected.filter(x=>!isTeacherDate(x.d.date));
 if(missing.length)return{message:'已选事项中有 '+missing.length+' 项缺少有效日期，尚未导入。请补充日期，或取消勾选这些事项。第一项：'+missing[0].d.title,index:missing[0].index};
 const bad=selected.find(x=>!x.d.title.trim()||x.d.title.trim().length>1000||x.d.time&&!/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(x.d.time));
 if(bad)return{message:'第 '+(bad.index+1)+' 项内容或时间无效，尚未导入。请填写 1 至 1000 字内容，时间可留空。',index:bad.index};
 return null;
}
