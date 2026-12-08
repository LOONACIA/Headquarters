// Vite가 처리하는 CSS 가져오기
declare module '*.css';

// 그림 가져오기: 번들의 주소 (작으면 data: 주소)
declare module '*.png' {
  const url: string;
  export default url;
}
