// AI-SRV-005 — 코스 생성 비동기 큐 이름. 컨트롤러(enqueue/조회)·모듈(등록)·프로세서(구독) 셋이 문자열을
// 따로 들고 있다가 오타로 어긋나는 걸 막기 위해 한 곳에서만 정의.
export const COURSE_QUEUE = 'course-generation';
