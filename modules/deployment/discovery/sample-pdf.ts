import type {RenderInput} from '../../drafting/index.ts'

// A deliberately bounded, single-page fixture for the offline renderer port.
export function samplePdf(input:RenderInput) {
  const ink='0.09 0.16 0.23', accent='0.02 0.39 0.36'
  let content=accent+' rg 48 726 516 3 re f\n'
  function line(text:string,y:number,size=12,bold=false,color=ink) {
    if (!/^[ -~]+$/.test(text) || text.length*size>820 || y<65) throw Error('fixture-layout')
    const safe=text.replace(/[()\\]/g,'\\$&')
    content+=color+' rg BT /F'+(bold?2:1)+' '+size+' Tf 48 '+y+' Td ('+safe+') Tj ET\n'
  }
  line('CAREER PILOT     /     SYNTHETIC REVIEW COPY',747,10,true,accent)
  line(input.job.title,672,28,true)
  line(input.job.company,645,15)
  let y=580
  function section(label:string,values:string[]) {
    line(label,y,11,true,accent)
    y-=28
    for (const value of values) {
      line(value,y)
      y-=23
    }
    y-=40
  }
  section('RESUME   /   PERSONAL PROJECT',input.resume.map(c=>c.text))
  section('COVER LETTER',input.letter.map(c=>c.text))
  section('APPLICATION ANSWERS',input.answers.flatMap(a=>[a.question,a.answer?.text??'Unanswered']))
  line('Offline fixture   /   For review only',65,10,false,accent)
  return documentBytes(content)
}

export function sampleResume(lines:string[]) {
  if (lines.length>12) throw Error('fixture-layout')
  let content='0.02 0.39 0.36 rg 48 726 516 3 re f\n'
  for (const [i,line] of lines.entries()) {
    if (!/^[a-zA-Z0-9 .,!?-]{1,68}$/.test(line)) throw Error('fixture-layout')
    const font=['/F2 22','/F1 16','/F2 13'][i]??'/F1 12'
    content+='0.09 0.16 0.23 rg BT '+font+' Tf 48 '+(680-i*38)+' Td ('+line+') Tj ET\n'
  }
  return documentBytes(content)
}

function documentBytes(content:string) {
  const objects=[
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Count 1 /Kids [3 0 R] >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R /F2 5 0 R >> >> /Contents 6 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold >>',
    '<< /Length '+content.length+' >>\nstream\n'+content+'endstream'
  ]
  let pdf='%PDF-1.4\n'
  let refs='0000000000 65535 f \n'
  for (const [index,obj] of objects.entries()) {
    refs+=String(pdf.length).padStart(10,'0')+' 00000 n \n'
    pdf+=(index+1)+' 0 obj\n'+obj+'\nendobj\n'
  }
  const start=pdf.length
  return Buffer.from(pdf+'xref\n0 7\n'+refs+'trailer\n<< /Size 7 /Root 1 0 R >>\nstartxref\n'+start+'\n%%EOF\n')
}
